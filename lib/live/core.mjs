// Shared Stellar helpers for the live demo. Runs in the browser, in Node scripts
// and in Vercel Functions. Testnet only.
import * as S from "@stellar/stellar-sdk";
import { assemble, bump } from "../assemble.mjs";
import tspec from "../../frontend/src/generated/treasury-spec.json" with { type: "json" };
import pspec from "../../frontend/src/generated/blendPool-spec.json" with { type: "json" };
import ospec from "../../frontend/src/generated/blendFixture-spec.json" with { type: "json" };

export { S };
export const U = 10_000_000n; // 7 decimals
export const RATE = 1_000_000_000_000n; // Blend b_rate / d_rate scale
export const SPECS = {
  treasury: new S.contract.Spec(tspec),
  pool: new S.contract.Spec(pspec),
  oracle: new S.contract.Spec(ospec),
};
// Any valid account id works as the source of a read-only simulation.
const READER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const addr = (x) => S.nativeToScVal(x, { type: "address" });
export const i128 = (x) => S.nativeToScVal(BigInt(x), { type: "i128" });

export function rpc(m) {
  return new S.rpc.Server(m.rpcUrl);
}

export function call(contractId, kind, method, args = {}) {
  const c = new S.Contract(contractId);
  if (Array.isArray(args)) return c.call(method, ...args);
  return c.call(method, ...SPECS[kind].funcArgsToScVals(method, args));
}

function unwrap(v) {
  if (v && typeof v.isOk === "function") {
    if (v.isOk()) return v.unwrap();
    throw new Error(`Contract returned error ${JSON.stringify(v.unwrapErr?.() ?? v)}`);
  }
  return v;
}

/** Read-only contract call through simulation. */
export async function read(m, contractId, kind, method, args = {}) {
  const tx = new S.TransactionBuilder(new S.Account(READER, "0"), {
    fee: "100",
    networkPassphrase: m.networkPassphrase,
  })
    .addOperation(call(contractId, kind, method, args))
    .setTimeout(60)
    .build();
  const sim = await rpc(m).simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(friendlyError(sim.error));
  if (!sim.result) throw new Error(`${method}: empty result`);
  if (!kind || Array.isArray(args)) return S.scValToNative(sim.result.retval);
  return unwrap(SPECS[kind].funcResToNative(method, sim.result.retval));
}

export async function tokenBalance(m, tokenId, owner) {
  return BigInt(await read(m, tokenId, null, "balance", [addr(owner)]));
}

const CONTRACT_ERRORS = {
  1: "Not authorized",
  3: "Amount must be positive",
  5: "Credit line is paused",
  6: "Payment has not been approved yet",
  7: "This invoice was already paid",
  8: "Payment approval expired, create a new one",
  9: "Payment details do not match the approval",
  10: "Blend pool rejected the request (check your borrowing power and balances)",
  11: "Token transfer rejected (check your balance)",
  13: "Repay amount does not cover the full debt",
  16: "Issuer has not allowlisted this holder",
  17: "Credit line has not been approved",
  18: "Credit line approval expired",
};
export function friendlyError(raw) {
  const s = String(raw ?? "");
  const m = s.match(/Error\(Contract, #(\d+)\)/);
  if (m && CONTRACT_ERRORS[m[1]]) return CONTRACT_ERRORS[m[1]];
  if (/Error\(Contract, #1206\)|#1206/.test(s)) return "Borrow would exceed your borrowing power (health factor below 1)";
  if (/#1205/.test(s)) return "Health factor too low for this action";
  if (/trustline|#13\b/i.test(s)) return "Missing token trustline";
  if (/balance|#10\b/i.test(s)) return "Insufficient balance";
  return s.length > 240 ? s.slice(0, 240) + "…" : s;
}

async function waitFor(m, hash) {
  const server = rpc(m);
  for (let i = 0; i < 60; i++) {
    let r;
    try {
      r = await server.getTransaction(hash);
    } catch {
      await sleep(1000);
      continue;
    }
    if (r.status === "SUCCESS") return r;
    if (r.status === "FAILED") throw Object.assign(new Error(`Transaction failed on ledger (${hash.slice(0, 8)}…)`), { hash });
    await sleep(1000);
  }
  throw Object.assign(new Error(`Confirmation timed out (${hash.slice(0, 8)}…)`), { hash });
}

/** Sign and submit an already built transaction. Returns { hash, result }. */
export async function submitSigned(m, tx) {
  const sent = await rpc(m).sendTransaction(tx);
  if (sent.status === "ERROR") {
    const code = sent.errorResult ? safeXdr(sent.errorResult) : "";
    throw Object.assign(new Error(`Network rejected transaction ${code}`.trim()), { retryable: true, hash: sent.hash });
  }
  const result = await waitFor(m, sent.hash);
  return { hash: sent.hash, result };
}
function safeXdr(x) {
  try {
    return x.toXDR("base64");
  } catch {
    return "";
  }
}

/**
 * Build, simulate, sign and submit a single Soroban operation.
 * `signer` is the transaction source and the authorizing account.
 */
export async function invoke(m, signer, operation, { retries = 2 } = {}) {
  const server = rpc(m);
  for (let attempt = 0; ; attempt++) {
    try {
      const account = await server.getAccount(signer.publicKey());
      const tx = new S.TransactionBuilder(account, { fee: "10000", networkPassphrase: m.networkPassphrase })
        .addOperation(operation)
        .setTimeout(120)
        .build();
      const sim = await server.simulateTransaction(tx);
      if (S.rpc.Api.isSimulationError(sim)) throw Object.assign(new Error(friendlyError(sim.error)), { simulation: true });
      if (S.rpc.Api.isSimulationRestore(sim)) {
        await restore(m, signer, sim.restorePreamble.transactionData);
        continue;
      }
      const built = assemble(tx, sim);
      let signed = built.transaction;
      signed.sign(signer);
      if (built.feeBump) {
        signed = bump(signed, signer.publicKey());
        signed.sign(signer);
      }
      const { hash, result } = await submitSigned(m, signed);
      const value = result.returnValue ? S.scValToNative(result.returnValue) : undefined;
      return { hash, value };
    } catch (e) {
      if (e.retryable && attempt < retries) {
        await sleep(1500 + attempt * 1000);
        continue;
      }
      throw e;
    }
  }
}

async function restore(m, signer, footprint) {
  const server = rpc(m);
  const account = await server.getAccount(signer.publicKey());
  const tx = new S.TransactionBuilder(account, { fee: "100000", networkPassphrase: m.networkPassphrase })
    .setSorobanData(footprint.build ? footprint.build() : footprint)
    .addOperation(S.Operation.restoreFootprint({}))
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  const ready = S.rpc.assembleTransaction(tx, sim).build();
  ready.sign(signer);
  await submitSigned(m, ready);
}

/** Classic (non-Soroban) transaction with one source and any extra signers. */
export async function classic(m, source, operations, extraSigners = [], { retries = 2 } = {}) {
  const server = rpc(m);
  for (let attempt = 0; ; attempt++) {
    try {
      const account = await server.getAccount(source.publicKey());
      let b = new S.TransactionBuilder(account, { fee: "2000", networkPassphrase: m.networkPassphrase }).setTimeout(120);
      for (const op of operations) b = b.addOperation(op);
      const tx = b.build();
      tx.sign(source, ...extraSigners);
      return await submitSigned(m, tx);
    } catch (e) {
      if (e.retryable && attempt < retries) {
        await sleep(1500 + attempt * 1000);
        continue;
      }
      throw e;
    }
  }
}

export const toUnits = (n) => {
  const [w, f = ""] = String(n).trim().split(".");
  return BigInt(w || "0") * U + BigInt((f + "0000000").slice(0, 7));
};
export const fromUnits = (x) => Number(BigInt(x)) / Number(U);

export function asset(m, key) {
  const a = m.assets[key];
  return new S.Asset(a.code, a.issuer);
}

export async function latestTime(m) {
  const l = await rpc(m).getLatestLedger();
  return BigInt(l.closeTime ?? Math.floor(Date.now() / 1000));
}
