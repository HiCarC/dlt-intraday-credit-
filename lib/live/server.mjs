// Server-side actions for the live demo (Vercel Functions + local dev server).
// Holds only testnet issuer and oracle-publisher keys. Visitor keys never reach the server.
import { createHash } from "node:crypto";
import { S, U, rpc, read, invoke, classic, call, addr, asset, toUnits } from "./core.mjs";
import { refreshPrices, currentPrices } from "./prices.mjs";
import manifest from "../../frontend/src/live-deployment.json" with { type: "json" };

export const m = manifest;
const STARTER_CASH = String(m.starterCash ?? 10000);
const MAX_TRADE = 100_000_000n * U;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function keysFrom(env) {
  const k = (name) => {
    if (!env[name]) throw new HttpError(503, `Server is missing ${name}`);
    return S.Keypair.fromSecret(env[name]);
  };
  return {
    rwaIssuer: () => k("LIVE_RWA_ISSUER_SECRET"),
    cashIssuer: () => k("LIVE_USD_ISSUER_SECRET"), // simulated NCB: issues EUR central bank money (and USDC)
    oracle: () => k("LIVE_ORACLE_SECRET"),
  };
}

const isAccount = (a) => typeof a === "string" && S.StrKey.isValidEd25519PublicKey(a);
const isContract = (a) => typeof a === "string" && S.StrKey.isValidContract(a);
const stroopsToString = (x) => {
  const s = BigInt(x);
  return `${s / U}.${(s % U).toString().padStart(7, "0")}`;
};

async function horizonAccount(address) {
  const r = await fetch(`${m.horizonUrl}/accounts/${address}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new HttpError(502, "Horizon unavailable");
  return r.json();
}

/** Fund fresh visitor accounts with testnet XLM through Friendbot. */
export async function fund({ addresses } = {}) {
  if (!Array.isArray(addresses) || addresses.length < 1 || addresses.length > 2 || !addresses.every(isAccount))
    throw new HttpError(400, "Provide one or two Stellar account addresses");
  await Promise.all(
    addresses.map(async (a) => {
      if (await horizonAccount(a)) return;
      for (let i = 0; i < 3; i++) {
        const r = await fetch(`https://friendbot.stellar.org/?addr=${a}`);
        if (r.ok || (await horizonAccount(a))) return;
        await new Promise((res) => setTimeout(res, 1500));
      }
      throw new HttpError(502, "Testnet Friendbot is unavailable, please retry in a minute");
    }),
  );
  return { funded: addresses };
}

/**
 * After the visitor deployed their controller: verify it is the genuine treasury
 * contract wired to this pool, then allowlist the holder (KYC) and send starter cash.
 */
export async function activate(env, { business, controller } = {}) {
  if (!isAccount(business) || !isContract(controller)) throw new HttpError(400, "Invalid business or controller address");
  const keys = keysFrom(env);
  const server = rpc(m);
  const wasm = await server.getContractWasmByContractId(controller);
  if (createHash("sha256").update(wasm).digest("hex") !== m.wasm.controller)
    throw new HttpError(400, "Controller is not the demo treasury controller contract");
  const cfg = await read(m, controller, "treasury", "config");
  if (
    cfg.business !== business ||
    cfg.pool !== m.contracts.pool ||
    cfg.collateral !== m.contracts.collateral ||
    cfg.oracle !== m.contracts.oracle ||
    cfg.guardian !== m.guardian
  )
    throw new HttpError(400, "Controller is not configured for this demo pool");

  const account = await horizonAccount(business);
  if (!account) throw new HttpError(400, "Business account is not funded");
  const col = m.assets.collateral;
  const line = account.balances.find((b) => b.asset_code === col.code && b.asset_issuer === col.issuer);
  if (!line) throw new HttpError(400, `Business must add the ${col.code} trustline first`);
  const cashLine = account.balances.find((b) => b.asset_code === m.assets.cash.code && b.asset_issuer === m.assets.cash.issuer);
  if (!cashLine) throw new HttpError(400, `Business must add the ${m.assets.cash.code} trustline first`);

  const tasks = [];
  const receipts = {};
  if (!line.is_authorized) {
    const rwa = keys.rwaIssuer(),
      cashIssuer = keys.cashIssuer();
    tasks.push(
      classic(
        m,
        cashIssuer,
        [
          S.Operation.setTrustLineFlags({ source: rwa.publicKey(), trustor: business, asset: asset(m, "collateral"), flags: { authorized: true } }),
          S.Operation.payment({ source: cashIssuer.publicKey(), destination: business, asset: asset(m, "cash"), amount: STARTER_CASH }),
        ],
        [rwa],
      ).then((r) => (receipts.kyc = r.hash)),
    );
  }
  const controllerAuthorized = await read(m, m.contracts.collateral, null, "authorized", [addr(controller)]).catch(() => false);
  if (!controllerAuthorized)
    tasks.push(
      invoke(m, keys.rwaIssuer(), call(m.contracts.collateral, null, "set_authorized", [addr(controller), S.nativeToScVal(true, { type: "bool" })])).then(
        (r) => (receipts.controller = r.hash),
      ),
    );
  await Promise.all(tasks);
  return { activated: true, receipts };
}

/**
 * Quote an atomic delivery-versus-payment swap between central bank money (EUR) and the bond token at the
 * oracle price. Returns a transaction pre-signed by the issuer; the visitor adds
 * their own signature, so neither leg can settle without the other.
 */
export async function trade(env, { business, side, amount } = {}) {
  if (!isAccount(business)) throw new HttpError(400, "Invalid business address");
  if (!["buy", "sell"].includes(side)) throw new HttpError(400, "side must be buy or sell");
  let input;
  try {
    input = toUnits(amount);
  } catch {
    throw new HttpError(400, "Invalid amount");
  }
  if (input <= 0n || input > MAX_TRADE) throw new HttpError(400, "Amount must be between 0 and 100,000,000");
  const keys = keysFrom(env);
  const prices = await currentPrices(m);
  const price = prices.collateral?.price;
  if (!price || price <= 0n) throw new HttpError(503, "Bill price unavailable");

  let cash, units;
  if (side === "buy") {
    cash = input;
    units = (cash * U) / price;
  } else {
    units = input;
    cash = (units * price) / U;
  }
  if (units <= 0n || cash <= 0n) throw new HttpError(400, "Amount too small");

  const source = await rpc(m).getAccount(business);
  const rwa = keys.rwaIssuer(),
    cashIssuer = keys.cashIssuer();
  const ops =
    side === "buy"
      ? [
          S.Operation.payment({ source: business, destination: m.issuers.cash, asset: asset(m, "cash"), amount: stroopsToString(cash) }),
          S.Operation.payment({ source: rwa.publicKey(), destination: business, asset: asset(m, "collateral"), amount: stroopsToString(units) }),
        ]
      : [
          S.Operation.payment({ source: business, destination: m.issuers.rwa, asset: asset(m, "collateral"), amount: stroopsToString(units) }),
          S.Operation.payment({ source: cashIssuer.publicKey(), destination: business, asset: asset(m, "cash"), amount: stroopsToString(cash) }),
        ];
  let b = new S.TransactionBuilder(source, { fee: "2000", networkPassphrase: m.networkPassphrase }).setTimeout(120);
  for (const op of ops) b = b.addOperation(op);
  const tx = b.addMemo(S.Memo.text(side === "buy" ? "DvP buy ESM 04/2030" : "DvP sell ESM 04/2030")).build();
  tx.sign(side === "buy" ? rwa : cashIssuer);
  return {
    xdr: tx.toXDR(),
    quote: { side, price: String(price), cash: String(cash), units: String(units), priceTimestamp: String(prices.collateral.timestamp) },
  };
}

/**
 * Simulated incoming T2 payments to the bank (from other participants) later in the day, so it can
 * repay its intraday credit. Paid from the simulated NCB issuer account; capped per call.
 */
const MAX_INFLOW = 20_000_000n * U;
export async function inflow(env, { business, amount } = {}) {
  if (!isAccount(business)) throw new HttpError(400, "Invalid bank address");
  let units;
  try {
    units = toUnits(amount);
  } catch {
    throw new HttpError(400, "Invalid amount");
  }
  if (units <= 0n || units > MAX_INFLOW) throw new HttpError(400, "Amount must be between 0 and 20,000,000");
  const account = await horizonAccount(business);
  const line = account?.balances.find((b) => b.asset_code === m.assets.cash.code && b.asset_issuer === m.assets.cash.issuer);
  if (!line) throw new HttpError(400, `Bank must hold a ${m.assets.cash.code} account first`);
  const r = await classic(m, keysFrom(env).cashIssuer(), [
    S.Operation.payment({ destination: business, asset: asset(m, "cash"), amount: stroopsToString(units) }),
  ]);
  return { hash: r.hash, amount: String(units) };
}

export async function prices(env, { force = false } = {}) {
  return refreshPrices(m, keysFrom(env).oracle(), { force });
}

/** Adapter: Web Request -> JSON Response with errors mapped to status codes. */
export async function handle(request, fn) {
  try {
    const body = request.method === "POST" ? await request.json().catch(() => ({})) : Object.fromEntries(new URL(request.url).searchParams);
    return Response.json(await fn(body), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const status = e.status ?? 500;
    if (status >= 500) console.error(e);
    return Response.json({ error: e.message ?? "Server error" }, { status, headers: { "cache-control": "no-store" } });
  }
}

/** ECMS valuation report (real ECB / Finanzagentur data + Eurosystem haircut engine). */
export async function valuation() {
  const { valuationReport } = await import("./eurodata.mjs");
  const report = await valuationReport(m.instrument);
  return { ...report, onChain: { collateralFactor: m.risk?.collateralFactor ?? null, pool: m.contracts.pool } };
}
