// End-to-end check of the live demo journey on Stellar testnet, using the exact
// visitor-side code the web app runs. Server actions are called in-process.
//   node scripts/live-e2e.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const keyFile = ".demo-secrets/live-demo-keys.json";
if (existsSync(keyFile)) {
  const k = JSON.parse(readFileSync(keyFile, "utf8"));
  process.env.LIVE_RWA_ISSUER_SECRET ??= k.rwaIssuer;
  process.env.LIVE_USD_ISSUER_SECRET ??= k.usdIssuer;
  process.env.LIVE_ORACLE_SECRET ??= k.oraclePublisher;
}
const server = await import("../lib/live/server.mjs");
const v = await import("../lib/live/visitor.mjs");
const m = server.m;
const api = async (name, body) => {
  const fn = { fund: server.fund, activate: server.activate, trade: server.trade, prices: server.prices, inflow: server.inflow }[name];
  return name === "fund" ? fn(body) : fn(process.env, body);
};
const U = v.U;
const t0 = Date.now();
const log = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);

log(`prices: ${JSON.stringify(await api("prices", {}))}`);
const w = v.newWallets();
const controller = await v.onboard(m, w, api, (id, st, hash) => st !== "active" && log(`${id} ${st} ${hash ?? ""}`));
log(`controller ${controller}`);
let s = await v.snapshot(m, w, controller);
assert.equal(s.wallet.cash, 10_000_000n * U);
assert.ok(s.wallet.kyc);

const buy = await v.trade(m, w, api, "buy", "8000000");
log(`bought ${Number(buy.quote.units) / 1e7} ESM2030 @ ${Number(buy.quote.price) / 1e7}: ${buy.hash}`);
s = await v.snapshot(m, w, controller);
assert.equal(s.wallet.cash, 2_000_000n * U);

const lock = await v.lock(m, w, controller, s.wallet.bill);
log(`locked: ${lock.hash}`);
s = await v.snapshot(m, w, controller);
log(`borrowing power EUR ${s.limit.toFixed(2)}, available EUR ${s.available.toFixed(2)}`);
assert.ok(s.limit > 7_500_000, "ECMS haircut 2.5% => ~97.5% credit");

const supplierBefore = s.supplierCash;
const p = await v.newPayment(m, w, controller, 5_000_000n * U);
try {
  await v.executePayment(m, w, controller, p);
  assert.fail("pay without approval must fail");
} catch (e) {
  log(`pay before approval rejected: ${e.message}`);
}
log(`approve: ${(await v.approvePayment(m, w, controller, p)).hash}`);
log(`pay: ${(await v.executePayment(m, w, controller, p)).hash}`);
s = await v.snapshot(m, w, controller);
assert.equal(s.supplierCash - supplierBefore, 5_000_000n * U);
assert.equal(s.wallet.cash, 2_000_000n * U, "bank T2 balance unchanged: payment funded by intraday credit");
log(`debt ${Number(s.debt) / 1e7}, health ${s.health?.toFixed(2)}, apr ${(s.borrowApr * 100).toFixed(2)}%`);

log(`incoming T2 payments: ${(await api("inflow", { business: v.kp(w.business).publicKey(), amount: "5000000" })).hash}`);
log(`repay: ${(await v.repayAll(m, w, controller)).hash}`);
s = await v.snapshot(m, w, controller);
assert.equal(s.debt, 0n);
log(`unlock: ${(await v.unlock(m, w, controller, s.locked + U)).hash}`);
s = await v.snapshot(m, w, controller);
assert.equal(s.locked, 0n);
const sell = await v.trade(m, w, api, "sell", (Number(s.wallet.bill) / 1e7).toFixed(7));
log(`sold: ${sell.hash}`);
s = await v.snapshot(m, w, controller);
log(`final cash EUR ${Number(s.wallet.cash) / 1e7}, ESM2030 ${Number(s.wallet.bill) / 1e7}`);
log("E2E PASSED");
