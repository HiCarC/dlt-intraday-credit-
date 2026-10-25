// Automated browser integration with a test wallet adapter. This is NOT native Freighter proof.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { S, view, save, call } from "./network.mjs";
const uiURL = process.env.DEMO_UI_URL ?? "http://127.0.0.1:5182/";
const messageHash = (s) =>
  S.hash(
    Buffer.concat([Buffer.from("Stellar Signed Message:\n"), Buffer.from(s)]),
  );
const m = JSON.parse(
  readFileSync(
    process.env.TREASURY_MANIFEST ?? "deployments/blend-product-testnet.json",
  ),
);
const secrets = JSON.parse(
  readFileSync(".demo-secrets/blend-product-keys.json"),
);
let role = "borrower",
  cancel = false,
  failReads = false,
  hide = false;
const hashes = [],
  checks = [];
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1100 },
  recordVideo: { dir: "evidence/browser-video" },
});
await context.route(/soroban-testnet\.stellar\.org/, async (route) => {
  const req = route.request();
  if (req.method() !== "POST") return route.continue();
  const body = req.postDataJSON();
  if (hide && body.method === "getTransaction")
    return route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          status: "NOT_FOUND",
          latestLedger: 1,
          latestLedgerCloseTime: "1",
          oldestLedger: 1,
          oldestLedgerCloseTime: "1",
        },
      },
    });
  if (failReads && body.method === "simulateTransaction")
    return route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: {
        jsonrpc: "2.0",
        id: body.id,
        result: { error: "Injected read outage", latestLedger: 1 },
      },
    });
  return route.continue();
});
await context.exposeBinding("walletBridge", async (_, r) => {
  const key = S.Keypair.fromSecret(secrets[role]);
  if (["REQUEST_ACCESS", "REQUEST_PUBLIC_KEY"].includes(r.type))
    return { publicKey: key.publicKey() };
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
  if (r.type === "SUBMIT_BLOB") {
    assert(
      r.blob.startsWith(
        `Treasury Credit login\nOrigin: ${new URL(uiURL).origin}\n`,
      ),
    );
    assert(r.blob.includes(key.publicKey()));
    return {
      signedBlob: Buffer.from(key.sign(messageHash(r.blob))).toString("base64"),
      signerAddress: key.publicKey(),
    };
  }
  if (r.type === "SUBMIT_TRANSACTION") {
    if (cancel) {
      cancel = false;
      throw new Error("User cancelled test signature");
    }
    assert.equal(r.accountToSign, key.publicKey());
    assert.equal(r.networkPassphrase, S.Networks.TESTNET);
    const tx = S.TransactionBuilder.fromXDR(
      r.transactionXdr,
      S.Networks.TESTNET,
    );
    const inner = tx.innerTransaction ?? tx;
    assert.equal(inner.source, key.publicKey());
    assert.equal(inner.operations.length, 1);
    assert.equal(inner.operations[0].type, "invokeHostFunction");
    assert.equal(
      S.Address.fromScAddress(
        inner.operations[0].func.invokeContract.contractAddress,
      ).toString(),
      m.contracts.controller,
    );
    tx.sign(key);
    hashes.push(Buffer.from(tx.hash()).toString("hex"));
    return { signedTransaction: tx.toXDR(), signerAddress: key.publicKey() };
  }
  throw new Error("Unexpected test wallet request " + r.type);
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
    } catch (e) {
      window.postMessage(
        {
          source: "FREIGHTER_EXTERNAL_MSG_RESPONSE",
          messagedId: event.data.messageId,
          apiError: { message: String(e) },
        },
        location.origin,
      );
    }
  }),
);
const page = await context.newPage();
let passed = false;
const errors = [];
const reconciliationErrors = [];
page.on("response", async (r) => {
  if (r.url().endsWith("/payments/reconcile") && r.status() >= 400)
    reconciliationErrors.push(await r.text());
});
page.on("pageerror", (e) => errors.push(String(e)));
async function connected(next) {
  role = next;
  await page
    .getByRole("button", { name: "Connect Freighter", exact: true })
    .click();
  await page
    .getByText(`Wallet role: ${next === "admin" ? "Approver" : "Business"}`, {
      exact: false,
    })
    .waitFor();
  await page
    .getByRole("button", { name: "Sign in to private workflow" })
    .click();
  await page
    .getByText(`API role: ${next === "admin" ? "approver" : "business"}`, {
      exact: false,
    })
    .waitFor({ timeout: 30000 });
}
async function confirmed(button) {
  const count = hashes.length;
  await button.click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[role="status"]')
        ?.textContent?.includes("confirmed"),
    null,
    { timeout: 120000 },
  );
  const deadline = Date.now() + 45000;
  while (hashes.length === count) {
    const alert = await page.getByRole("alert").allTextContents();
    if (alert.length) throw new Error(alert.join(" "));
    if (Date.now() > deadline) throw new Error("No transaction was submitted");
    await page.waitForTimeout(100);
  }
  const hash = hashes.at(-1);
  await page.waitForFunction(
    (h) => {
      const t = document.querySelector('[role="status"]')?.textContent;
      return t?.includes(h) && t.includes("confirmed");
    },
    hash,
    { timeout: 120000 },
  );
  return hash;
}
try {
  await page.goto(uiURL);
  await page
    .getByText("Live reads", { exact: false })
    .waitFor({ timeout: 30000 });
  checks.push("real pool snapshot and both synthetic debt assets loaded");
  await connected("borrower");
  await confirmed(
    page.getByRole("button", { name: "Supply to Blend", exact: true }),
  );
  for (const asset of ["usd", "usdt"]) {
    await connected("admin");
    await page
      .getByLabel("Verification evidence (private)")
      .fill("Synthetic supplier, verified only for this local test fixture");
    await page
      .getByRole("button", { name: "Attest supplier verification" })
      .click();
    await page.getByLabel("Debt asset").selectOption(asset);
    await page
      .getByLabel("Invoice reference")
      .fill(`Browser fixture ${asset} ${Date.now()}`);
    const prepared = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/treasury/payments") &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Prepare exact payment" }).click();
    const invoice = (await (await prepared).json()).payment.invoice;
    console.log("Prepared", asset, invoice);
    const card = page.locator("article").filter({ hasText: invoice });
    await confirmed(
      card.getByRole("button", { name: "Approve exact onchain payment" }),
    );
    await connected("borrower");
    await confirmed(
      page
        .locator("article")
        .filter({ hasText: invoice })
        .getByRole("button", { name: "Borrow and pay supplier atomically" }),
    );
    await page.getByLabel("Collateral amount").fill("110");
    await confirmed(
      page.getByRole("button", { name: "Repay accrued debt", exact: false }),
    );
    checks.push(
      `${asset}: approved manual payment, direct supplier receipt and accrued repayment`,
    );
  }
  await page.getByLabel("Collateral amount").fill("1000");
  await confirmed(
    page.getByRole("button", { name: "Withdraw through Blend health checks" }),
  );
  // Cancellation must not be presented as a submitted payment or a balance change.
  cancel = true;
  const before = hashes.length;
  await page.getByLabel("Collateral amount").fill("1");
  await page
    .getByRole("button", { name: "Supply to Blend", exact: true })
    .click();
  await page
    .getByRole("alert")
    .filter({ hasText: "cancelled" })
    .waitFor({ timeout: 20000 });
  assert.equal(hashes.length, before);
  checks.push("wallet cancellation leaves no submitted transaction");
  failReads = true;
  await page
    .getByText("Reads unavailable; borrowing estimates disabled")
    .waitFor({ timeout: 35000 });
  assert(
    (await page.locator("main").innerText()).includes(
      "Last successful refresh: 2026",
    ),
  );
  checks.push(
    "read outage disables estimates and retains last successful refresh",
  );
  failReads = false;
  await page
    .getByText("Live reads", { exact: false })
    .waitFor({ timeout: 35000 });
  await call(
    S.Keypair.fromSecret(secrets.admin),
    m.contracts.controller,
    "set_paused",
    { paused: true },
    "treasury",
  );
  await page
    .getByText("Application pause: true", { exact: false })
    .waitFor({ timeout: 35000 });
  await call(
    S.Keypair.fromSecret(secrets.admin),
    m.contracts.controller,
    "set_paused",
    { paused: false },
    "treasury",
  );
  await page
    .getByText("Application pause: false", { exact: false })
    .waitFor({ timeout: 35000 });
  checks.push("external controller changes refresh without page reload");
  hide = true;
  await page
    .getByRole("button", { name: "Supply to Blend", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "pending" })
    .waitFor({ timeout: 30000 });
  checks.push("hash visible immediately and pending status retained");
  hide = false;
  await page.getByRole("button", { name: "Recheck status" }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "confirmed" })
    .waitFor({ timeout: 30000 });
  checks.push("pending transaction can be rechecked without resubmission");
  // Leave no debt and return the last one-unit collateral supply.
  await confirmed(
    page.getByRole("button", { name: "Withdraw through Blend health checks" }),
  );
  assert.equal(errors.length, 0);
  assert.equal(
    await view(
      S.Keypair.fromSecret(secrets.admin),
      m.contracts.controller,
      "debt",
      { asset: m.contracts.usd },
      "treasury",
    ),
    0n,
  );
  assert.equal(
    await view(
      S.Keypair.fromSecret(secrets.admin),
      m.contracts.controller,
      "debt",
      { asset: m.contracts.usdt },
      "treasury",
    ),
    0n,
  );
  await page.screenshot({
    path: "evidence/treasury-browser.png",
    fullPage: true,
  });
  assert.deepEqual(reconciliationErrors, []);
  assert.deepEqual(errors, []);
  passed = true;
  save("evidence/treasury-browser.json", {
    at: new Date().toISOString(),
    passed: true,
    scope: "Automated test wallet adapter, not native Freighter",
    controller: m.contracts.controller,
    hashes,
    checks,
    browserErrors: errors,
    reconciliationErrors,
  });
  console.log(
    JSON.stringify(
      { passed: true, transactions: hashes.length, checks },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(await page.locator("body").innerText());
  throw error;
} finally {
  await context.close();
  if (passed) await page.video().saveAs("evidence/blend-product-demo.webm");
  await browser.close();
}
