// Browser regressions for section navigation and payment authorization display.
// Wallet, private API and chain RPC are mocked: nothing is signed, submitted or read from testnet.
// Requires the UI dev server (`pnpm dev`); the private API server is not needed.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const uiURL = process.env.UI_URL ?? "http://127.0.0.1:5174/";
const m = JSON.parse(readFileSync("frontend/public/deployment.json", "utf8"));
const now = Math.floor(Date.now() / 1000);
const hex = (c) => c.repeat(64);
const h = (action, status, c) => ({ action, status, hash: hex(c) });
const record = (id, status, history) => ({
  id: hex(id),
  status,
  history,
  source: "manual-unverified-payable",
  payment: {
    business: m.business,
    controller: m.contracts.controller,
    pool: m.contracts.pool,
    network: hex("1"),
    recipient: m.supplier,
    asset: m.contracts.usd,
    amount: "1000000000",
    invoice: hex(id),
    version: 1,
    expires: String(now + 420),
    nonce: hex("2"),
  },
});
const payments = [
  record("a", "approve_payment_confirmed", [
    h("revoke_payment", "confirmed", "c"),
    h("approve_payment", "confirmed", "d"),
  ]),
  record("b", "revoke_payment_pending", [
    h("approve_payment", "confirmed", "e"),
    h("revoke_payment", "pending", "f"),
  ]),
  record("3", "revoke_payment_confirmed", [
    h("approve_payment", "confirmed", "4"),
    h("revoke_payment", "confirmed", "5"),
  ]),
  record("6", "confirmed", [
    h("approve_payment", "confirmed", "7"),
    h("pay", "confirmed", "8"),
  ]),
];
let role = "business";
// Like the private API: /logout ends the session, /login starts one, and /session
// answers 401 in between. Each page opens with an existing session.
let signedIn = true;
const responses = {
  "/status": () => ({
    network: "testnet",
    productionEnabled: false,
    controller: m.contracts.controller,
    business: m.business,
    approver: m.approver,
    monitor: null,
    maintenanceFailure: null,
  }),
  "/route-status": () => ({
    admission: { active: true, expires_at: String(now + 6 * 86400) },
  }),
  "/session": () => (signedIn ? { address: m[role], role } : undefined),
  "/payments": () => payments,
  "/suppliers": () => [{ address: m.supplier, active: true }],
  "/monitor": () => null,
  "/incidents": () => [],
  "/challenge": () => ({ id: "mock", message: "Mocked login challenge" }),
  "/login": () => ((signedIn = true), { address: m[role], role }),
  "/logout": () => ((signedIn = false), { ok: true }),
};
const sections = ["overview", "position", "payments", "route", "monitoring"];
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
async function open(viewport) {
  signedIn = true;
  const context = await browser.newContext({ viewport });
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.fulfill({ contentType: "text/css", body: "" }),
  );
  await context.route(/soroban-testnet\.stellar\.org/, (route) => {
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "POST, OPTIONS",
    };
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postDataJSON();
    return route.fulfill({
      headers: cors,
      json: {
        jsonrpc: "2.0",
        id: body?.id ?? 1,
        error: { code: -32603, message: "Mocked chain unavailable" },
      },
    });
  });
  await context.route(/\/api\/treasury\//, (route) => {
    const path =
      "/" + new URL(route.request().url()).pathname.split("/api/treasury/")[1];
    const reply = responses[path];
    if (!reply)
      return route.fulfill({ status: 404, json: { error: "Unmocked " + path } });
    const body = reply();
    return body === undefined
      ? route.fulfill({ status: 401, json: { error: "Wallet login required" } })
      : route.fulfill({ json: body });
  });
  await context.exposeBinding("walletBridge", async (_, r) => {
    const publicKey = m[role];
    if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(r.type))
      return { publicKey };
    if (["REQUEST_ALLOWED_STATUS", "SET_ALLOWED_STATUS"].includes(r.type))
      return { isAllowed: true };
    if (r.type === "REQUEST_CONNECTION_STATUS") return { isConnected: true };
    if (r.type === "REQUEST_NETWORK_DETAILS")
      return {
        networkDetails: {
          network: "TESTNET",
          networkPassphrase: m.networkPassphrase,
          sorobanRpcUrl: m.rpcUrl,
          networkUrl: "https://horizon-testnet.stellar.org",
        },
      };
    if (r.type === "SUBMIT_BLOB")
      return { signedBlob: "bW9jaw==", signerAddress: publicKey };
    throw new Error("Mock wallet refuses " + r.type);
  });
  await context.addInitScript(() =>
    window.addEventListener("message", async (event) => {
      if (
        event.source !== window ||
        event.data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST"
      )
        return;
      const reply = await window
        .walletBridge(event.data)
        .catch((e) => ({ apiError: { message: String(e) } }));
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
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(uiURL);
  await page
    .locator("article.payment")
    .nth(payments.length - 1)
    .waitFor();
  await page
    .getByText("Reads unavailable; borrowing estimates disabled")
    .waitFor();
  return { context, page, errors };
}
const selected = (page) =>
  page.evaluate(() =>
    document
      .querySelector('nav a[aria-current="location"]')
      ?.getAttribute("href")
      ?.slice(1),
  );
async function expectSelected(page, id, label) {
  await page
    .waitForFunction(
      (id) =>
        document
          .querySelector('nav a[aria-current="location"]')
          ?.getAttribute("href") === `#${id}`,
      id,
      { timeout: 4000 },
    )
    .catch(async () => {
      throw new Error(`${label}: expected ${id}, got ${await selected(page)}`);
    });
}
const scrollTo = (page, y) =>
  page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), y);
const atBottom = (page) =>
  page.evaluate(
    () => scrollY + innerHeight >= document.documentElement.scrollHeight - 2,
  );
async function navigation(viewport) {
  const name = `${viewport.width}x${viewport.height}`;
  const { context, page, errors } = await open(viewport);
  await expectSelected(page, "overview", `${name} page top`);
  await scrollTo(page, 1e6);
  await expectSelected(page, "monitoring", `${name} maximum scroll`);
  await scrollTo(page, 0);
  await expectSelected(page, "overview", `${name} back to top`);
  for (const id of sections.slice(1, -1)) {
    await page.evaluate(
      (id) =>
        document
          .getElementById(id)
          .scrollIntoView({ block: "start", behavior: "instant" }),
      id,
    );
    const expected = (await atBottom(page)) ? "monitoring" : id;
    await expectSelected(page, expected, `${name} scrolled to ${id}`);
  }
  for (const id of [...sections, "route", "position", "monitoring"]) {
    await page.locator(`nav a[href="#${id}"]`).click();
    await expectSelected(page, id, `${name} clicked ${id}`);
    await page.waitForTimeout(900);
    await expectSelected(page, id, `${name} settled after clicking ${id}`);
    const top = await page.evaluate(
      (id) => document.getElementById(id).getBoundingClientRect().top,
      id,
    );
    assert(top < viewport.height, `${name} ${id} is not in view (${top})`);
    const link = await page.evaluate(() => {
      const nav = document.querySelector("nav").getBoundingClientRect();
      const a = document
        .querySelector('nav a[aria-current="location"]')
        .getBoundingClientRect();
      return a.left >= nav.left - 1 && a.right <= nav.right + 1;
    });
    assert(link, `${name} selected ${id} link is scrolled out of the nav`);
  }
  assert.deepEqual(errors, []);
  await context.close();
  console.log(`ok   navigation ${name}`);
}
async function paymentCards() {
  const { context, page, errors } = await open({ width: 1440, height: 1100 });
  await page
    .getByRole("button", { name: "Connect Freighter", exact: true })
    .click();
  await page.getByText("Wallet role: Business").waitFor();
  await page
    .getByRole("button", { name: "Sign in to private workflow" })
    .click();
  await page.getByText("API role: business").waitFor();
  // Actions stay disabled until the sign-in refresh settles.
  await page.waitForFunction(() => !document.querySelector(".progress.on"));
  const card = (id) =>
    page.locator("article.payment").filter({ hasText: hex(id) });
  const badges = (id) => card(id).locator("header .badge").allTextContents();
  const step = (id) => card(id).locator(".steps li").nth(1);
  const button = (id, name) => card(id).getByRole("button", { name });
  const primary = async (id, name) =>
    (await button(id, name).getAttribute("class"))
      ?.split(" ")
      .includes("primary") ?? false;
  const approve = "Approve exact onchain payment",
    pay = "Borrow and pay supplier atomically",
    reconcile = "Reconcile submitted payment",
    revoke = "Revoke onchain approval";

  assert.deepEqual(await badges("a"), ["Approved onchain"]);
  assert.equal(await card("a").getByText("Approval revoked").count(), 0);
  assert.equal(await step("a").textContent(), "Approved onchain");
  assert.match(await step("a").getAttribute("class"), /\bdone\b/);
  assert.equal(await primary("a", pay), true);
  assert.equal(await button("a", pay).isEnabled(), true);
  assert.equal(await primary("a", approve), false);
  console.log("ok   revoke before approve shows the effective approval");

  assert.deepEqual(await badges("b"), [
    "Revocation pending",
    "Approved onchain",
  ]);
  assert.match(await step("b").getAttribute("class"), /\bdone\b/);
  assert.equal(await primary("b", reconcile), true);
  assert.equal(await primary("b", pay), false);
  console.log("ok   pending revocation keeps the confirmed approval");

  assert.deepEqual(await badges("3"), ["Approval revoked"]);
  assert.equal(await step("3").textContent(), "Approval revoked");
  assert.match(await step("3").getAttribute("class"), /\brevoked\b/);
  assert.equal(await primary("3", approve), false);
  assert.equal(await primary("3", pay), false);
  console.log("ok   revocation after approval is shown as revoked");

  assert.deepEqual(await badges("6"), ["Paid to supplier"]);
  for (const name of [approve, pay, revoke])
    assert.equal(await button("6", name).count(), 0, `paid card shows ${name}`);
  // Reconciliation of a settled payment lives in the row's Details disclosure.
  assert.equal(await button("6", reconcile).count(), 0);
  await card("6").locator("details.more > summary").click();
  assert.equal(await button("6", reconcile).count(), 1);
  console.log("ok   paid payments keep actions hidden");
  assert.deepEqual(errors, []);
  await context.close();
}
try {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1440, height: 1100 },
    { width: 390, height: 844 },
  ])
    await navigation(viewport);
  await paymentCards();
  console.log("UI regressions passed");
} finally {
  await browser.close();
}
