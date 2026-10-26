// Renders the treasury UI in fixed states for design review.
// Usage: node scripts/ui-screenshots.mjs <output-dir>
// Starts a screenshot-only Vite server (frontend/vite.screenshots.config.ts) whose chain module
// returns a populated fixture snapshot. Freighter and the private API are mocked; nothing is
// signed, submitted or read from testnet. Google Fonts load normally.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
const out = resolve(process.argv[2] ?? "ui-screenshots");
mkdirSync(out, { recursive: true });
const port = Number(process.env.SHOT_PORT ?? 5192);
const base = `http://127.0.0.1:${port}/`;
const m = JSON.parse(readFileSync("frontend/public/deployment.json", "utf8"));
const now = Math.floor(Date.now() / 1000);
const hexOf = (seed) => createHash("sha256").update(`invoice-${seed}`).digest("hex");
const h = (action, status, seed) => ({ action, status, hash: hexOf(seed) });
const record = (seed, status, history, amount, expires, source) => ({
  id: hexOf(seed),
  status,
  history,
  source,
  payment: {
    business: m.business,
    controller: m.contracts.controller,
    pool: m.contracts.pool,
    network: hexOf(99),
    recipient: m.supplier,
    asset: m.contracts.usd,
    amount,
    invoice: hexOf(seed),
    version: 1,
    expires: String(expires),
    nonce: hexOf(seed + 50),
  },
});
const payments = [
  record(11, "approve_payment_confirmed", [h("approve_payment", "confirmed", 12)], "4500000000", now + 420, "manual-unverified-payable"),
  record(21, "prepared", [], "10000000000", now + 560, "manual-unverified-payable"),
  record(31, "confirmed", [h("approve_payment", "confirmed", 32), h("pay", "confirmed", 33)], "9004200000", now - 5 * 3600, "manual-unverified-payable"),
  record(41, "revoke_payment_confirmed", [h("approve_payment", "confirmed", 42), h("revoke_payment", "confirmed", 43)], "2750000000", now - 26 * 3600, "manual-unverified-payable"),
];
const freeze = {
  id: "pool-freeze-5390102",
  kind: "POOL_FREEZE",
  status: "OPEN",
  lossAttribution: "UNDETERMINED",
  openedAt: new Date((now - 3 * 3600) * 1000).toISOString(),
  ledger: 5390102,
  hash: hexOf(77),
};
const states = {
  "first-visit": { role: null, route: now + 6 * 86400 },
  business: { role: "business", route: now + 6 * 86400 },
  approver: { role: "approver", route: now + 20 * 3600, incidents: [freeze] },
  stress: { role: "business", route: 0, suspended: true, pending: true, error: true },
};
function server() {
  const child = spawn(
    "npx",
    ["vite", "--config", "vite.screenshots.config.ts", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: "frontend", stdio: ["ignore", "pipe", "pipe"] },
  );
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error("Vite did not start")), 30000);
    const watch = (d) => {
      if (String(d).includes(base) || String(d).includes("ready in")) {
        clearTimeout(timer);
        ok(child);
      }
    };
    child.stdout.on("data", watch);
    child.stderr.on("data", (d) => process.stderr.write(d));
    child.on("exit", (c) => fail(new Error("Vite exited " + c)));
  });
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const vite = await server();
const manifest = [];
const problems = [];
async function open(name, viewport) {
  const s = states[name];
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const responses = {
    "/status": () => ({ network: "testnet", productionEnabled: false, controller: m.contracts.controller, business: m.business, approver: m.approver, monitor: { available: true, lastSuccess: new Date((now - 240) * 1000).toISOString(), openIncidents: s.incidents?.length ?? 0 }, maintenanceFailure: null }),
    "/route-status": () => ({ admission: { active: !s.suspended, expires_at: String(s.suspended ? now - 2 * 3600 : s.route) } }),
    "/session": () => (s.signed ? { address: m[s.role], role: s.role } : undefined),
    "/payments": () => (s.signed ? payments : []),
    "/suppliers": () => (s.signed ? [{ address: m.supplier, active: true }] : []),
    "/monitor": () => ({ available: true, lastSuccess: new Date((now - 240) * 1000).toISOString(), openIncidents: s.incidents?.length ?? 0 }),
    "/incidents": () => (s.signed ? (s.incidents ?? []) : []),
    "/challenge": () => ({ id: "mock", message: "Mocked login challenge" }),
    "/login": () => ((s.signed = true), { address: m[s.role], role: s.role }),
    "/logout": () => ((s.signed = false), { ok: true }),
  };
  s.signed = false;
  await context.route(/soroban-testnet\.stellar\.org|horizon-testnet/, (route) => route.fulfill({ status: 503, body: "mocked" }));
  await context.route(/\/api\/treasury\//, (route) => {
    const path = "/" + new URL(route.request().url()).pathname.split("/api/treasury/")[1];
    const reply = responses[path];
    if (!reply) return route.fulfill({ status: 404, json: { error: "Unmocked " + path } });
    const body = reply();
    return body === undefined ? route.fulfill({ status: 401, json: { error: "Sign in required" } }) : route.fulfill({ json: body });
  });
  await context.exposeBinding("walletBridge", async (_, r) => {
    const publicKey = m[s.role ?? "business"];
    if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(r.type)) return { publicKey };
    if (["REQUEST_ALLOWED_STATUS", "SET_ALLOWED_STATUS"].includes(r.type)) return { isAllowed: true };
    if (r.type === "REQUEST_CONNECTION_STATUS") return { isConnected: true };
    if (r.type === "REQUEST_NETWORK_DETAILS")
      return { networkDetails: { network: "TESTNET", networkPassphrase: m.networkPassphrase, sorobanRpcUrl: m.rpcUrl, networkUrl: "https://horizon-testnet.stellar.org" } };
    if (r.type === "SUBMIT_BLOB") return { signedBlob: "bW9jaw==", signerAddress: publicKey };
    throw new Error("Mock wallet refuses " + r.type);
  });
  await context.addInitScript(
    ({ pending }) => {
      if (pending) localStorage.setItem("treasury-pending", JSON.stringify({ hash: "7f3c9a1e52b04d6c8e2f1a9b3c7d5e60f4a2b8c1d9e3f7a5b6c0d2e4f8a1b3c5", stage: "pending" }));
      window.addEventListener("message", async (event) => {
        if (event.source !== window || event.data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
        const reply = await window.walletBridge(event.data).catch((e) => ({ apiError: { message: String(e) } }));
        window.postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: event.data.messageId, ...reply }, location.origin);
      });
    },
    { pending: !!s.pending },
  );
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(`${name}: ${e}`));
  page.on("console", (msg) => msg.type() === "error" && !/status of 401/.test(msg.text()) && problems.push(`${name} console: ${msg.text()}`));
  await page.goto(`${base}?state=${name}`);
  await page.getByText("Live reads").first().waitFor();
  if (s.role) {
    await page.getByRole("button", { name: "Connect Freighter", exact: true }).click();
    await page.waitForFunction((r) => document.querySelector(".acct")?.textContent.includes(`Wallet role: ${r}`), s.role === "business" ? "Business" : "Approver");
    await page.getByRole("button", { name: "Sign in to private workflow" }).click();
    await page.waitForFunction(() => document.querySelectorAll("article.payment").length === 4 && !document.querySelector(".progress.on"));
  }
  if (s.error) {
    await page.getByRole("button", { name: "Supply to Blend", exact: true }).click();
    await page.getByRole("alert").waitFor();
    await page.waitForFunction(() => !document.querySelector(".progress.on"));
  }
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ content: "html{scroll-behavior:auto!important} *{caret-color:transparent!important}" });
  return { context, page };
}
async function shot(page, file, caption, y = 0) {
  await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), y);
  await page.waitForFunction((y) => Math.abs(scrollY - Math.min(y, document.documentElement.scrollHeight - innerHeight)) < 2, y);
  await page.waitForTimeout(250);
  const path = resolve(out, file);
  await page.screenshot({ path });
  manifest.push({ path, caption });
}
try {
  const desktop = { width: 1440, height: 900 },
    mobile = { width: 390, height: 844 };
  // First impressions
  {
    const { context, page } = await open("first-visit", desktop);
    await shot(page, "01-first-visit-desktop.png", "first-visit · desktop 1440×900 · first viewport, no wallet");
    await context.close();
  }
  {
    const { context, page } = await open("business", desktop);
    for (const name of ["Withdraw through Blend health checks", "Repay accrued debt (amount is debit limit)", "Supply to Blend", "Borrow and pay supplier atomically"])
      if ((await page.getByRole("button", { name, exact: name !== "Borrow and pay supplier atomically" }).count()) < 1) problems.push(`business: button "${name}" not found`);
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    console.log(`business desktop page height: ${height}px (${(height / desktop.height).toFixed(2)} viewports)`);
    // At least five evenly spaced slices, overlapping so nothing hides under the sticky
    // masthead; the file names stay stable across rounds as the page gets shorter.
    const slices = Math.max(5, Math.ceil((height - desktop.height) / (desktop.height - 120)) + 1);
    const step = (height - desktop.height) / (slices - 1);
    for (let i = 0; i < slices; i++) {
      const y = Math.round(Math.min(i * step, height - desktop.height));
      const shown = await page.evaluate((y) => {
        const names = { overview: "hero and status strip", payments: "payment register", position: "collateral and debt", route: "route and incidents", monitoring: "monitoring" };
        const seen = Object.entries(names).filter(([id]) => {
          const el = document.getElementById(id), top = el.offsetTop, bottom = top + el.offsetHeight;
          return bottom > y + 140 && top < y + innerHeight - 140;
        }).map(([, n]) => n);
        if (y + innerHeight >= document.documentElement.scrollHeight - 2) seen.push("footer");
        return seen.join(", ");
      }, y);
      await shot(page, `02-business-desktop-${i + 1}.png`, `business · desktop 1440×900 · slice ${i + 1}/${slices} · ${shown}`, y);
    }
    await context.close();
  }
  {
    // Shortened visible labels must keep their full accessible names.
    const { context, page } = await open("approver", desktop);
    for (const name of ["Approve or renew testnet route", "Observe and maintain demo now", "Prepare exact payment"])
      if ((await page.getByRole("button", { name, exact: true }).count()) !== 1) problems.push(`approver: button "${name}" not found exactly once`);
    if ((await page.getByText("Application pause: false").count()) !== 1) problems.push("approver: Application pause text missing");
    await shot(page, "03-approver-desktop.png", "approver · desktop 1440×900 · first viewport, cheque awaiting approval");
    const y = await page.evaluate(() => document.getElementById("route").getBoundingClientRect().top + scrollY - 69);
    await shot(page, "04-approver-route.png", "approver · desktop 1440×900 · route expiring in 20 h and open issuer incident", y);
    await context.close();
  }
  {
    const { context, page } = await open("stress", desktop);
    await shot(page, "05-stress-desktop.png", "stress · desktop 1440×900 · route suspended, HF 1.04, liquidatable with auction, pending tx, error alert");
    await context.close();
  }
  {
    const { context, page } = await open("first-visit", mobile);
    await shot(page, "06-first-visit-mobile.png", "first-visit · mobile 390×844 · first viewport");
    await context.close();
  }
  {
    const { context, page } = await open("business", mobile);
    for (let i = 0; i < 3; i++) await shot(page, `07-business-mobile-${i + 1}.png`, `business · mobile 390×844 · slice ${i + 1}/3`, i * (mobile.height - 140));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (overflow > 0) problems.push(`business mobile: horizontal overflow ${overflow}px`);
    await context.close();
  }
  for (const [viewport, file, label] of [[desktop, "08-submission-desktop.png", "desktop 1440×900"], [mobile, "09-submission-mobile.png", "mobile 390×844"]]) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.goto(`${base}submission.html`);
    await page.evaluate(() => document.fonts.ready);
    await shot(page, file, `submission.html · ${label} · judges' walkthrough, first viewport`);
    await context.close();
  }
  writeFileSync(resolve(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`${manifest.length} screenshots → ${out}/manifest.json`);
  if (problems.length) console.log("Problems:\n" + problems.join("\n"));
} finally {
  await browser.close();
  vite.kill();
}
