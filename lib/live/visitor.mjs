// Visitor-side demo flow. Browser-safe (no Node built-ins). The two demo wallets
// (Treasurer = business, CFO = approver) are throwaway testnet keypairs.
// Manifest asset keys: collateral (bill token), cash (credit / payment asset), alt (second debt reserve).
import { S, U, RATE, SPECS, read, invoke, classic, call, submitSigned, latestTime, asset, toUnits } from "./core.mjs";
import { indicativeApr } from "../blend-view.mjs";

export { U, toUnits };
const enc = (s) => new TextEncoder().encode(s);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const randomBytes = () => crypto.getRandomValues(new Uint8Array(32));

export function newWallets() {
  return { business: S.Keypair.random().secret(), approver: S.Keypair.random().secret() };
}
export const kp = (secret) => S.Keypair.fromSecret(secret);

/**
 * Full onboarding. `api(name, body)` calls the server functions.
 * `progress(stepId, status, hash?)` drives the UI checklist.
 */
export async function onboard(m, wallets, api, progress = () => {}) {
  const business = kp(wallets.business),
    approver = kp(wallets.approver);
  const run = async (id, fn) => {
    progress(id, "active");
    try {
      const r = await fn();
      progress(id, "done", r?.hash);
      return r;
    } catch (e) {
      progress(id, "error");
      throw e;
    }
  };
  await run("fund", () => api("fund", { addresses: [business.publicKey(), approver.publicKey()] }));
  const [, deployed] = await Promise.all([
    run("trust", () =>
      classic(m, business, [
        S.Operation.changeTrust({ asset: asset(m, "collateral") }),
        S.Operation.changeTrust({ asset: asset(m, "cash") }),
      ]),
    ),
    run("deploy", () => deployController(m, business.publicKey(), approver)),
  ]);
  const controller = deployed.value;
  await Promise.all([
    run("kyc", async () => {
      const r = await api("activate", { business: business.publicKey(), controller });
      return { hash: r.receipts?.kyc };
    }),
    run("route", () => approveRoute(m, approver, controller)),
  ]);
  return controller;
}

export async function deployController(m, businessAddress, approver) {
  const constructorArgs = SPECS.treasury.funcArgsToScVals("__constructor", {
    business: businessAddress,
    approver: approver.publicKey(),
    pool: m.contracts.pool,
    pool_hash: unhex(m.wasm.pool),
    collateral: m.contracts.collateral,
    debts: [m.contracts.cash, m.contracts.alt],
    oracle: m.contracts.oracle,
    guardian: m.guardian,
  });
  return invoke(
    m,
    approver,
    S.Operation.createCustomContract({
      address: new S.Address(approver.publicKey()),
      wasmHash: unhex(m.wasm.controller),
      salt: randomBytes(),
      constructorArgs,
    }),
  );
}

export async function approveRoute(m, approver, controller) {
  const expires_at = (await latestTime(m)) + 30n * 86400n;
  const evidence_hash = S.hash(enc("InstantRepo demo credit line: synthetic testnet route, no regulatory approval"));
  return invoke(m, approver, call(controller, "treasury", "approve_route", { expires_at, evidence_hash }));
}

/** Atomic swap at the oracle price: issuer pre-signs, the Treasurer co-signs. */
export async function trade(m, wallets, api, side, amount) {
  const business = kp(wallets.business);
  const q = await api("trade", { business: business.publicKey(), side, amount: String(amount) });
  const tx = S.TransactionBuilder.fromXDR(q.xdr, m.networkPassphrase);
  // Check what we sign: exactly two payments, and the leg we pay matches our request.
  const ops = tx.operations;
  const mine = ops.find((o) => o.source === business.publicKey());
  const theirs = ops.find((o) => o.source !== business.publicKey());
  const expectIn = side === "buy" ? m.assets.collateral : m.assets.cash;
  const expectOut = side === "buy" ? m.assets.cash : m.assets.collateral;
  if (
    ops.length !== 2 ||
    tx.source !== business.publicKey() ||
    mine?.type !== "payment" ||
    theirs?.type !== "payment" ||
    mine.asset.code !== expectOut.code ||
    mine.asset.issuer !== expectOut.issuer ||
    toUnits(mine.amount) !== BigInt(side === "buy" ? q.quote.cash : q.quote.units) ||
    theirs.destination !== business.publicKey() ||
    theirs.asset.code !== expectIn.code ||
    toUnits(theirs.amount) !== BigInt(side === "buy" ? q.quote.units : q.quote.cash)
  )
    throw new Error("Quote does not match the requested trade; not signed");
  tx.sign(business);
  const r = await submitSigned(m, tx);
  return { hash: r.hash, quote: q.quote };
}

export const lock = (m, wallets, controller, units) =>
  invoke(m, kp(wallets.business), call(controller, "treasury", "supply", { amount: BigInt(units) }));

export const unlock = (m, wallets, controller, units) =>
  invoke(m, kp(wallets.business), call(controller, "treasury", "withdraw", { amount: BigInt(units) }));

export async function newPayment(m, wallets, controller, amountUnits) {
  const now = await latestTime(m);
  const ref = `INV-${new Date().getFullYear()}-${String(Math.floor(Math.random() * 9000) + 1000)}`;
  return {
    ref,
    business: kp(wallets.business).publicKey(),
    controller,
    pool: m.contracts.pool,
    network: hex(S.hash(enc(m.networkPassphrase))),
    recipient: m.supplier.address,
    asset: m.contracts.cash,
    amount: String(amountUnits),
    invoice: hex(S.hash(enc(`${ref}:${hex(randomBytes())}`))),
    version: 1,
    expires: String(now + 3600n),
    nonce: hex(randomBytes()),
  };
}
const paymentArg = (p) => ({
  business: p.business,
  controller: p.controller,
  pool: p.pool,
  network: unhex(p.network),
  recipient: p.recipient,
  asset: p.asset,
  amount: BigInt(p.amount),
  invoice: unhex(p.invoice),
  version: p.version,
  expires: BigInt(p.expires),
  nonce: unhex(p.nonce),
});

export const approvePayment = (m, wallets, controller, p) =>
  invoke(m, kp(wallets.approver), call(controller, "treasury", "approve_payment", { payment: paymentArg(p) }));

export const executePayment = (m, wallets, controller, p) =>
  invoke(m, kp(wallets.business), call(controller, "treasury", "pay", { payment: paymentArg(p) }));

export async function repayAll(m, wallets, controller) {
  const due = BigInt(await read(m, controller, "treasury", "debt", { asset: m.contracts.cash }));
  if (due === 0n) throw new Error("Nothing to repay");
  // Interest accrues every ledger; Blend refunds whatever is not needed.
  const max_amount = due + due / 1000n + U / 100n;
  return invoke(m, kp(wallets.business), call(controller, "treasury", "repay", { asset: m.contracts.cash, max_amount, close: true }));
}

// ---------- read model ----------
const entry = (map, index) =>
  map instanceof Map ? map.get(index) : Array.isArray(map) ? map.find(([k]) => k === index)?.[1] : map?.[index];

async function horizonBalances(m, address) {
  const r = await fetch(`${m.horizonUrl}/accounts/${address}`);
  if (!r.ok) return null;
  const a = await r.json();
  const find = (x) => a.balances.find((b) => b.asset_code === x.code && b.asset_issuer === x.issuer);
  const bill = find(m.assets.collateral),
    cash = find(m.assets.cash);
  return {
    xlm: Number(a.balances.find((b) => b.asset_type === "native")?.balance ?? 0),
    bill: bill ? toUnits(bill.balance) : 0n,
    cash: cash ? toUnits(cash.balance) : 0n,
    kyc: !!bill?.is_authorized,
  };
}

export async function snapshot(m, wallets, controller) {
  const business = kp(wallets.business).publicKey();
  const price = (id) => read(m, m.contracts.oracle, "oracle", "lastprice", { asset: { tag: "Stellar", values: [id] } });
  const [wallet, supplier, pc, pu, rc, ru, positions, debt] = await Promise.all([
    horizonBalances(m, business),
    horizonBalances(m, m.supplier.address),
    price(m.contracts.collateral),
    price(m.contracts.cash),
    read(m, m.contracts.pool, "pool", "get_reserve", { asset: m.contracts.collateral }),
    read(m, m.contracts.pool, "pool", "get_reserve", { asset: m.contracts.cash }),
    controller ? read(m, controller, "treasury", "positions") : null,
    controller ? read(m, controller, "treasury", "debt", { asset: m.contracts.cash }) : 0n,
  ]);
  const lockedB = positions ? BigInt(entry(positions.collateral, rc.config.index) ?? 0n) : 0n;
  const locked = (lockedB * BigInt(rc.data.b_rate)) / RATE;
  const billPrice = Number(pc?.price ?? 0n) / 1e7,
    cashPrice = Number(pu?.price ?? U) / 1e7;
  const cFactor = Number(rc.config.c_factor) / 1e7,
    lFactor = Number(ru.config.l_factor) / 1e7;
  const lockedValue = (Number(locked) / 1e7) * billPrice;
  const debtValue = (Number(debt) / 1e7) * cashPrice;
  const limit = lockedValue * cFactor;
  const debtAdj = debtValue / lFactor;
  return {
    at: Date.now(),
    wallet,
    supplierCash: supplier?.cash ?? 0n,
    price: { bill: billPrice, cash: cashPrice, timestamp: Number(pc?.timestamp ?? 0) },
    locked,
    lockedValue,
    debt: BigInt(debt),
    debtValue,
    limit,
    available: Math.max(0, limit - debtAdj) * lFactor,
    health: debtAdj > 0 ? limit / debtAdj : null,
    cFactor,
    lFactor,
    borrowApr: Number(indicativeApr(ru)) / 1e7,
  };
}
