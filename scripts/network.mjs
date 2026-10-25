import { assemble, bump } from "../lib/assemble.mjs";
import * as S from "@stellar/stellar-sdk";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
export { S };
import { networkConfig, assertRpcNetwork } from "../lib/network-config.mjs";
export const profile = networkConfig(
  process.env.STELLAR_NETWORK ?? "testnet",
  process.env.STELLAR_RPC_URL,
);
export const { rpcUrl, networkPassphrase } = profile;
export const server = new S.rpc.Server(rpcUrl);
export const json = (x) =>
  JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
export { creditErrors as errorNames } from "../lib/credit-errors.mjs";
import { creditErrors as errorNames } from "../lib/credit-errors.mjs";
export function decodeError(message) {
  const text = String(message);
  const match = text.match(/Error\(Contract,\s*#?(\d+)\)/);
  return match
    ? `${errorNames[Number(match[1])] ?? "ContractError"} (${match[1]}): ${text}`
    : text;
}
export const evidence = [];
export async function submit(
  key,
  operations,
  soroban = false,
  label = "transaction",
  footprint,
  restoreAttempts = 0,
) {
  await assertRpcNetwork(server, profile);
  const account = await server.getAccount(key.publicKey());
  let tx = new S.TransactionBuilder(account, {
    fee: "10000",
    networkPassphrase,
  }).setTimeout(180);
  if (footprint) tx.setSorobanData(footprint);
  for (const op of operations) tx.addOperation(op);
  tx = tx.build();
  let needsFeeBump = false;
  if (soroban) {
    const sim = await server.simulateTransaction(tx);
    if (S.rpc.Api.isSimulationError(sim))
      throw new Error(
        label.startsWith("SAC.")
          ? `SAC simulation rejected: ${sim.error}`
          : label.startsWith("credit.") || label.startsWith("oracle.")
            ? decodeError(sim.error)
            : `Contract simulation rejected: ${sim.error}`,
      );
    if (S.rpc.Api.isSimulationRestore(sim)) {
      if (restoreAttempts >= 2)
        throw new Error(
          "Restoration remains unavailable after signed retries; no business call was submitted",
        );
      await submit(
        key,
        [S.Operation.restoreFootprint({})],
        true,
        "restore archived state",
        sim.restorePreamble.transactionData,
      );
      return submit(
        key,
        operations,
        soroban,
        label,
        footprint,
        restoreAttempts + 1,
      );
    }
    const built = assemble(tx, sim);
    tx = built.transaction;
    needsFeeBump = built.feeBump;
  }
  tx.sign(key);
  if (needsFeeBump) {
    tx = bump(tx, key);
    tx.sign(key);
  }
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR")
    throw new Error(`${label}: ${sent.errorResult?.toXDR("base64")}`);
  for (let n = 0; n < 90; n++) {
    const result = await server.getTransaction(sent.hash);
    if (result.status === "SUCCESS") {
      const entry = {
        label,
        stage: "confirmed",
        hash: sent.hash,
        ledger: result.ledger,
        at: new Date().toISOString(),
      };
      evidence.push(entry);
      console.log(`✓ ${label}: ${sent.hash}`);
      return result;
    }
    if (result.status === "FAILED") {
      evidence.push({
        label,
        hash: sent.hash,
        stage: "submitted-failure",
        resultXdr: result.resultXdr?.toXDR("base64"),
      });
      throw Object.assign(
        new Error(
          `${label}: transaction ${sent.hash} failed ${result.resultXdr?.toXDR("base64")}`,
        ),
        {
          stage: "submitted-failure",
          hash: sent.hash,
          resultXdr: result.resultXdr,
        },
      );
    }
    await delay(1500);
  }
  throw new Error(
    `${label}: confirmation timed out; inspect ${sent.hash} before retrying`,
  );
}
export function spec(kind) {
  const filename = {
    credit: "rwa_credit_line",
    oracle: "mock_nav_oracle",
    treasury: "blend_treasury",
    blendFixture: "blend_fixture",
    blendPool: "pool",
  }[kind];
  if (!filename) throw new Error(`Unknown contract kind ${kind}`);
  return S.contract.Spec.fromWasm(
    readFileSync(kind === "blendPool" ? "vendor/blend/pool.wasm" : `target/wasm32v1-none/release/${filename}.wasm`),
  );
}
export function operation(id, method, args, kind) {
  return new S.Contract(id).call(
    method,
    ...spec(kind).funcArgsToScVals(method, args),
  );
}
export function unwrap(value) {
  if (value && typeof value.isOk === "function") {
    if (value.isOk()) return value.unwrap();
    throw new Error(json(value));
  }
  return value;
}
export async function call(key, id, method, args = {}, kind = "credit") {
  const result = await submit(
    key,
    [operation(id, method, args, kind)],
    true,
    `${kind}.${method}`,
  );
  return result.returnValue
    ? unwrap(spec(kind).funcResToNative(method, result.returnValue))
    : undefined;
}
export async function view(key, id, method, args = {}, kind = "credit") {
  await assertRpcNetwork(server, profile);
  const account = await server.getAccount(key.publicKey());
  const tx = new S.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(operation(id, method, args, kind))
    .setTimeout(60)
    .build();
  const result = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(result))
    throw new Error(
      kind === "credit" || kind === "oracle"
        ? decodeError(result.error)
        : `${kind} read failed: ${result.error}`,
    );
  if (S.rpc.Api.isSimulationRestore(result))
    throw new Error(
      "Restoration required: submit the same call through the signed CLI to restore archived state first.",
    );
  if (!result.result) throw new Error("No simulated return value");
  return unwrap(spec(kind).funcResToNative(method, result.result.retval));
}
export async function sac(key, id, method, args) {
  return submit(
    key,
    [new S.Contract(id).call(method, ...args)],
    true,
    `SAC.${method}`,
  );
}
export async function tokenBalance(key, id, owner) {
  await assertRpcNetwork(server, profile);
  const account = await server.getAccount(key.publicKey());
  const tx = new S.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(
      new S.Contract(id).call(
        "balance",
        S.nativeToScVal(owner, { type: "address" }),
      ),
    )
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim))
    throw new Error(`SAC simulation rejected: ${sim.error}`);
  return S.scValToNative(sim.result.retval);
}
export async function deploy(key, kind, args) {
  const filename = {
    credit: "rwa_credit_line",
    oracle: "mock_nav_oracle",
    treasury: "blend_treasury",
    blendFixture: "blend_fixture",
    blendPool: "pool",
  }[kind];
  if (!filename) throw new Error(`Unknown contract kind ${kind}`);
  const wasm = readFileSync(kind === "blendPool" ? "vendor/blend/pool.wasm" : `target/wasm32v1-none/release/${filename}.wasm`);
  let hash = S.hash(wasm);
  const codeKey = S.xdr.LedgerKey.contractCode(
    new S.xdr.LedgerKeyContractCode({ hash }),
  );
  const existing = await server.getLedgerEntries(codeKey);
  if (existing.entries.length === 0) {
    const uploaded = await submit(
      key,
      [S.Operation.uploadContractWasm({ wasm })],
      true,
      `upload ${kind}`,
    );
    hash = S.scValToNative(uploaded.returnValue);
  } else console.log(`Using already installed ${kind} WASM`);
  const result = await submit(
    key,
    [
      S.Operation.createCustomContract({
        address: new S.Address(key.publicKey()),
        wasmHash: hash,
        constructorArgs: spec(kind).funcArgsToScVals("__constructor", args),
      }),
    ],
    true,
    `deploy ${kind}`,
  );
  return S.scValToNative(result.returnValue);
}
export function save(path, value) {
  mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
  writeFileSync(path, json(value) + "\n");
}

export async function ledgerTimestamp() {
  const latest = await server.getLatestLedger();
  if (!latest.closeTime)
    throw new Error("Latest closed ledger timestamp unavailable");
  return BigInt(latest.closeTime);
}
