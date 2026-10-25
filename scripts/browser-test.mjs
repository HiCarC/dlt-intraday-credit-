// End-to-end test with a local Freighter message-protocol test adapter.
// Keys stay in this Node process. The browser receives public addresses and
// signed envelopes only. The signed transactions execute on real testnet.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { S, view, save } from "./network.mjs";
const d = JSON.parse(readFileSync("deployments/browser.json", "utf8"));
const secrets = JSON.parse(readFileSync(".demo-secrets/keys.json", "utf8"));
let role = "borrower";
const hashes = [];
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1100 },
});
await context.route("**/deployment.json", (route) =>
  route.fulfill({ json: d }),
);
await context.exposeBinding("walletBridge", async (_, request) => {
  const key = S.Keypair.fromSecret(secrets[role]);
  if (
    request.type === "REQUEST_ACCESS" ||
    request.type === "REQUEST_PUBLIC_KEY"
  )
    return { publicKey: key.publicKey() };
  if (request.type === "REQUEST_CONNECTION_STATUS")
    return { isConnected: true };
  if (request.type === "REQUEST_NETWORK_DETAILS")
    return {
      networkDetails: {
        network: "TESTNET",
        networkPassphrase: d.networkPassphrase,
        sorobanRpcUrl: d.rpcUrl,
        networkUrl: "https://horizon-testnet.stellar.org",
      },
    };
  if (request.type === "SUBMIT_TRANSACTION") {
    assert.equal(request.accountToSign, key.publicKey());
    assert.equal(request.networkPassphrase, S.Networks.TESTNET);
    const tx = S.TransactionBuilder.fromXDR(
      request.transactionXdr,
      S.Networks.TESTNET,
    );
    const inner = tx.innerTransaction ?? tx;
    assert.equal(inner.source, key.publicKey());
    for (const op of inner.operations) {
      assert.equal(op.type, "invokeHostFunction");
    }
    tx.sign(key);
    return { signedTransaction: tx.toXDR(), signerAddress: key.publicKey() };
  }
  throw new Error(`Unexpected wallet request ${request.type}`);
});
await context.addInitScript(() =>
  window.addEventListener("message", async (event) => {
    if (
      event.source !== window ||
      event.data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST"
    )
      return;
    try {
      const reply = await window.walletBridge(event.data);
      window.postMessage(
        {
          source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
          messagedId: event.data.messageId,
          ...reply,
        },
        location.origin,
      );
    } catch (error) {
      window.postMessage(
        {
          source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
          messagedId: event.data.messageId,
          apiError: { message: String(error) },
        },
        location.origin,
      );
    }
  }),
);
const page = await context.newPage();
const browserErrors = [];
page.on("pageerror", (e) => browserErrors.push(String(e)));
async function connected(nextRole) {
  role = nextRole;
  await page.locator("header button").click();
  await page
    .locator(".result")
    .getByText(`Connected ${d.addresses[role]}`, { exact: true })
    .waitFor({ timeout: 30000 });
}
async function screen(name) {
  await page.locator("nav").getByRole("button", { name, exact: false }).click();
}
async function confirmed(button) {
  await button.click();
  await page
    .locator(".result")
    .getByText("Confirmed on Stellar Testnet.", { exact: true })
    .waitFor({ timeout: 180000 });
  const link = page.locator(".result a");
  const hash = (await link.textContent())?.match(/^[a-f0-9]{64}/)?.[0];
  assert.ok(hash);
  hashes.push(hash);
}
async function rejected(button, error) {
  await button.click();
  await page
    .locator(".result pre")
    .filter({ hasText: error })
    .waitFor({ timeout: 60000 });
  assert.equal(await page.locator(".result a").count(), 0);
}
try {
  await page.goto(process.env.DEMO_UI_URL ?? "http://127.0.0.1:5173");
  await page.getByRole("heading", { name: "Treasury", exact: true }).waitFor();
  await connected("borrower");
  await page.getByLabel("Amount", { exact: true }).fill("1000");
  await confirmed(
    page.getByRole("button", { name: "Deposit RWA", exact: true }),
  );
  await screen("Supplier payment");
  await page.getByLabel("Mock USD amount", { exact: true }).fill("800");
  await confirmed(
    page.getByRole("button", { name: "Pay supplier", exact: false }),
  );
  await rejected(
    page.getByRole("button", { name: "Pay supplier", exact: false }),
    "InvoiceAlreadyUsed",
  );
  await connected("admin");
  await screen("Issuer / admin");
  await confirmed(
    page.getByRole("button", { name: "Liquidation NAV", exact: true }),
  );
  await confirmed(
    page.getByRole("button", { name: "Accept latest NAV", exact: true }),
  );
  await connected("outsider");
  await screen("Liquidation");
  await page.getByLabel("Intended liquidator").selectOption("outsider");
  await page.getByLabel("Debt to repay").fill("50");
  await rejected(
    page.getByRole("button", { name: "Liquidate ↗", exact: true }),
    "UnauthorizedLiquidator",
  );
  await connected("admin");
  await screen("Issuer / admin");
  await confirmed(
    page.getByRole("button", { name: "Approve demo outsider", exact: true }),
  );
  await connected("outsider");
  await screen("Liquidation");
  await rejected(
    page.getByRole("button", { name: "Liquidate ↗", exact: true }),
    "IssuerUnauthorized",
  );
  await connected("liquidator");
  await page.getByLabel("Intended liquidator").selectOption("liquidator");
  await confirmed(
    page.getByRole("button", { name: "Liquidate ↗", exact: true }),
  );
  const p = await view(
    S.Keypair.fromSecret(secrets.admin),
    d.contracts.credit,
    "position",
    { borrower: d.addresses.borrower },
  );
  assert.equal(p.debt_amount, 7500000000n);
  assert.equal(p.collateral_amount, 9400000000n);
  await page.screenshot({
    path: "deployments/browser-liquidation.png",
    fullPage: true,
  });
  await connected("rwaIssuer");
  await screen("Issuer / admin");
  await page.getByRole("button", { name: "Target vault", exact: true }).click();
  await confirmed(
    page.getByRole("button", { name: "Revoke / freeze holder", exact: true }),
  );
  await connected("admin");
  await confirmed(
    page.getByRole("button", { name: "Mark impaired", exact: true }),
  );
  await connected("borrower");
  await screen("Supplier payment");
  await page
    .getByRole("button", { name: "New random reference", exact: true })
    .click();
  await page.getByLabel("Mock USD amount", { exact: true }).fill("1");
  await rejected(
    page.getByRole("button", { name: "Pay supplier", exact: false }),
    "PositionImpaired",
  );
  await screen("Treasury");
  await page.screenshot({
    path: "deployments/browser-treasury.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "deployments/browser-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(browserErrors, []);
  save("deployments/browser-evidence.json", {
    wallet:
      "Local Freighter protocol test adapter; not a real extension session",
    network: "Stellar testnet",
    confirmedTransactions: hashes,
    positionBeforeImpairment: p,
    browserErrors,
  });
  console.log(
    `Browser flow passed: ${hashes.length} confirmed transactions, independent authorization rejections, and impairment rejection.`,
  );
} finally {
  await browser.close();
}
