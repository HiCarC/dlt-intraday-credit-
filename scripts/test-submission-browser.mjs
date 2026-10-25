// Read-only checks against the built static site. Mainnet RPC responses below are mocked.
import { chromium } from "playwright";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { Networks, Asset } from "@stellar/stellar-sdk";
const base = process.env.SUBMISSION_UI_URL ?? "http://127.0.0.1:5178";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
const checks = [];
const errors = [];
mkdirSync("docs/evidence", { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1100 },
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  // The build test is deterministic and read-only; real settlement has a separate browser suite.
  await page.route(/soroban-testnet\.stellar\.org/, (route) => {
    const body = route.request().postDataJSON();
    return route.fulfill({
      json:
        body.method === "getNetwork"
          ? {
              jsonrpc: "2.0",
              id: body.id,
              result: { passphrase: Networks.TESTNET, protocolVersion: 29 },
            }
          : {
              jsonrpc: "2.0",
              id: body.id,
              error: {
                code: -32603,
                message:
                  "Mocked unavailable state for static build verification",
              },
            },
    });
  });
  await page.goto(base);
  await page
    .getByRole("heading", { name: "Treasury", exact: true })
    .waitFor({ timeout: 60000 });
  assert.equal(await page.locator('a[href="/treasury.html"]').count(), 0);
  await page
    .getByRole("link", { name: "Architecture, evidence and walkthrough" })
    .click();
  await page.waitForFunction(
    () => document.querySelectorAll("#evidence a").length >= 6,
  );
  for (const href of await page
    .locator('a[href^="/submission/"]')
    .evaluateAll((links) => links.map((a) => a.getAttribute("href")))) {
    const response = await page.request.get(new URL(href, base).href);
    assert.equal(response.status(), 200, href);
    assert.doesNotMatch(response.headers()["content-type"] ?? "", /text\/html/);
  }
  const video = await page.locator("video").getAttribute("src");
  assert.ok(video);
  assert.equal(
    (await page.request.head(new URL(video, base).href)).status(),
    200,
  );
  await page.screenshot({
    path: "docs/evidence/clean-product-submission-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
  await page.screenshot({
    path: "docs/evidence/clean-product-submission-mobile.png",
    fullPage: true,
  });
  checks.push(
    "Built submission page, evidence links, recording, desktop/mobile layout",
  );
  await page.goto(`${base}/freighter-test.html`);
  await page
    .getByRole("button", { name: "Connect actual Freighter" })
    .waitFor();
  checks.push("Built testnet wallet setup entry point loads");
  await page.route("**/deployment-mainnet.json", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
  );
  await page.goto(`${base}/?network=mainnet`);
  await page.getByText(/Deployment unavailable/).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Connect Freighter" }).count(),
    0,
  );
  checks.push("Absent mainnet manifest does not fall back to testnet");

  await page.unroute("**/deployment-mainnet.json");
  const mock = JSON.parse(
    readFileSync("frontend/public/deployment.json", "utf8"),
  );
  Object.assign(mock, {
    network: "mainnet",
    networkPassphrase: Networks.PUBLIC,
    rpcUrl: "https://mock-mainnet.invalid",
    purpose: "mock-asset-demonstration",
  });
  for (const kind of ["collateral", "debt"])
    mock.contracts[kind] = new Asset(
      mock.assets[kind].code,
      mock.assets[kind].issuer,
    ).contractId(Networks.PUBLIC);
  for (const kind of ["collateral", "debt"])
    mock.assets[kind].sac = mock.contracts[kind];
  let network = Networks.TESTNET;
  let scenarioRequests = 0;
  let signingRequests = 0;
  await page.route("**/deployment-mainnet.json", (route) =>
    route.fulfill({ json: mock }),
  );
  await page.route("https://mock-mainnet.invalid/**", (route) => {
    const body = route.request().postDataJSON();
    return route.fulfill({
      json:
        body.method === "getNetwork"
          ? {
              jsonrpc: "2.0",
              id: body.id,
              result: { passphrase: network, protocolVersion: 29 },
            }
          : {
              jsonrpc: "2.0",
              id: body.id,
              error: {
                code: -32603,
                message: "Mocked unavailable state; no mainnet request made",
              },
            },
    });
  });
  await page.route("**/scenarios-final2.json", (route) => {
    scenarioRequests++;
    return route.abort();
  });
  await page.goto(`${base}/?network=mainnet`);
  await page.getByText(/RPC network does not match/).waitFor();
  checks.push("RPC network mismatch blocks app initialization");
  network = Networks.PUBLIC;
  await page.exposeBinding("walletBridge", async (_, request) => {
    if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(request.type))
      return { publicKey: mock.addresses.borrower };
    if (request.type === "REQUEST_NETWORK_DETAILS")
      return {
        networkDetails: {
          network: "TESTNET",
          networkPassphrase: Networks.TESTNET,
        },
      };
    if (request.type === "SUBMIT_TRANSACTION") signingRequests++;
    throw new Error("Unexpected wallet request");
  });
  await page.addInitScript(() =>
    window.addEventListener("message", async (event) => {
      if (
        event.source !== window ||
        event.data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST"
      )
        return;
      const reply = await window.walletBridge(event.data);
      window.postMessage(
        {
          source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
          messagedId: event.data.messageId,
          ...reply,
        },
        location.origin,
      );
    }),
  );
  await page.goto(`${base}/?network=mainnet`);
  await page.getByRole("heading", { name: "Treasury", exact: true }).waitFor();
  assert.match(
    await page.locator(".notice").textContent(),
    /MAINNET.*MOCK-ASSET/,
  );
  assert.match(
    await page.locator(".identity a").getAttribute("href"),
    /explorer\/public\/contract/,
  );
  await page
    .getByRole("button", { name: "Connect Freighter", exact: false })
    .click();
  await page
    .locator(".result pre")
    .filter({ hasText: "Switch Freighter to Stellar mainnet" })
    .waitFor();
  assert.equal(signingRequests, 0);
  assert.equal(scenarioRequests, 0);
  checks.push(
    "Mocked mainnet uses public explorer, excludes testnet scenarios and rejects a testnet wallet before signing",
  );
  assert.deepEqual(errors, []);
  writeFileSync(
    "docs/evidence/clean-product-submission-checks.json",
    JSON.stringify(
      {
        completed: true,
        verifiedAt: new Date().toISOString(),
        checks,
        pageErrors: errors,
        rpcMode:
          "Mocked RPC state for static build checks; real testnet settlement is recorded separately",
        mainnetEvidence:
          "Mocked network boundary checks only; no mainnet deployment, transaction or signing",
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    `Passed ${checks.length} static submission/network browser checks`,
  );
} finally {
  await browser.close();
}
