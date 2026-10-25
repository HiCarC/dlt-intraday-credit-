import * as S from "@stellar/stellar-sdk";
import treasury from "./generated/treasury-spec.json" with { type: "json" };
import pool from "./generated/blendPool-spec.json" with { type: "json" };
import oracle from "./generated/blendFixture-spec.json" with { type: "json" };
import { assemble, bump } from "./shared/assemble.mjs";
export { S };
export const specs = {
  treasury: new S.contract.Spec(treasury),
  pool: new S.contract.Spec(pool),
  oracle: new S.contract.Spec(oracle),
};
export const plain = (x) =>
  JSON.parse(
    JSON.stringify(x, (_, v) =>
      typeof v === "bigint"
        ? String(v)
        : v instanceof Map
          ? Object.fromEntries(v)
          : v,
    ),
  );
export function assertManifest(m) {
  if (
    m.interfaceVersion !== "blend-product-v1" ||
    m.network !== "testnet" ||
    m.productionEnabled !== false ||
    m.networkPassphrase !== S.Networks.TESTNET
  )
    throw Error("Only blend-product-v1 testnet deployments are supported");
}
export async function rpcFor(m) {
  assertManifest(m);
  const r = new S.rpc.Server(m.rpcUrl);
  if ((await r.getNetwork()).passphrase !== m.networkPassphrase)
    throw Error("RPC network mismatch");
  return r;
}
export async function read(
  m,
  kind,
  method,
  args = {},
  rpc = new S.rpc.Server(m.rpcUrl),
) {
  const tx = new S.TransactionBuilder(new S.Account(m.approver, "0"), {
    fee: "100",
    networkPassphrase: m.networkPassphrase,
  })
    .addOperation(
      new S.Contract(
        m.contracts[
          kind === "treasury"
            ? "controller"
            : kind === "oracle"
              ? "services"
              : "pool"
        ],
      ).call(method, ...specs[kind].funcArgsToScVals(method, args)),
    )
    .setTimeout(60)
    .build();
  const sim = await rpc.simulateTransaction(tx);
  if (
    S.rpc.Api.isSimulationError(sim) ||
    S.rpc.Api.isSimulationRestore(sim) ||
    !sim.result
  )
    throw Error("State unavailable or restoration required");
  let v = specs[kind].funcResToNative(method, sim.result.retval);
  if (v?.isOk) {
    if (!v.isOk()) throw Error("Contract read rejected");
    v = v.unwrap();
  }
  return v;
}
export async function sacRead(
  m,
  asset,
  method,
  owner,
  rpc = new S.rpc.Server(m.rpcUrl),
) {
  const args = owner ? [S.nativeToScVal(owner, { type: "address" })] : [];
  const tx = new S.TransactionBuilder(new S.Account(m.approver, "0"), {
    fee: "100",
    networkPassphrase: m.networkPassphrase,
  })
    .addOperation(new S.Contract(asset).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await rpc.simulateTransaction(tx);
  if (
    S.rpc.Api.isSimulationError(sim) ||
    S.rpc.Api.isSimulationRestore(sim) ||
    !sim.result
  )
    throw Error("Token read unavailable");
  return S.scValToNative(sim.result.retval);
}
export async function snapshot(m, rpc = new S.rpc.Server(m.rpcUrl)) {
  const pinnedInstance = await rpc.getContractInstance(m.contracts.pool);
  if (
    pinnedInstance.executable.type !== "contractExecutableWasm" ||
    pinnedInstance.executable.value.toString() !== m.wasm.pool
  )
    return plain({
      at: new Date().toISOString(),
      admission: await read(m, "treasury", "admission_status", {}, rpc),
      pinsMatch: false,
      positions: null,
      poolAuthorized: null,
      controllerAuthorized: null,
      agentMatches: null,
    });
  const [
    admission,
    positions,
    poolConfig,
    balance,
    authorized,
    controllerAuthorized,
    admin,
    instance,
  ] = await Promise.all([
    read(m, "treasury", "admission_status", {}, rpc),
    read(m, "pool", "get_positions", { address: m.contracts.controller }, rpc),
    read(m, "pool", "get_config", {}, rpc),
    sacRead(m, m.contracts.collateral, "balance", m.contracts.pool, rpc),
    sacRead(m, m.contracts.collateral, "authorized", m.contracts.pool, rpc),
    sacRead(
      m,
      m.contracts.collateral,
      "authorized",
      m.contracts.controller,
      rpc,
    ),
    sacRead(m, m.contracts.collateral, "admin", undefined, rpc),
    rpc.getContractInstance(m.contracts.pool),
  ]);
  const code = instance.executable.value?.toString();
  return plain({
    at: new Date().toISOString(),
    admission,
    positions,
    poolConfig,
    poolCollateralBalance: balance,
    poolAuthorized: authorized,
    controllerAuthorized,
    collateralAdmin: admin,
    pinsMatch:
      code === m.wasm.pool && poolConfig.oracle === m.contracts.services,
    agentMatches: admin === m.agent,
  });
}
export function paymentArgs(p) {
  return {
    ...p,
    amount: BigInt(p.amount),
    expires: BigInt(p.expires),
    invoice: Buffer.from(p.invoice, "hex"),
    nonce: Buffer.from(p.nonce, "hex"),
    network: Buffer.from(p.network, "hex"),
  };
}
export async function receipt(m, p, hash, method = "pay") {
  const rpc = await rpcFor(m),
    r = await rpc.getTransaction(hash);
  if (["NOT_FOUND", "PENDING"].includes(r.status))
    return { status: "pending", hash };
  if (!r.envelopeXdr) throw Error("Receipt envelope unavailable");
  assertExactPaymentEnvelope(m, p, r.envelopeXdr.toXDR("base64"), method);
  return {
    status: r.status === "SUCCESS" ? "confirmed" : "failed",
    hash,
    ledger: r.ledger,
  };
}
export function assertExactPaymentEnvelope(m, p, envelope, method = "pay") {
  let t = S.TransactionBuilder.fromXDR(envelope, m.networkPassphrase);
  if (t.innerTransaction) t = t.innerTransaction;
  const args =
    method === "revoke_payment"
      ? { invoice: Buffer.from(p.invoice, "hex") }
      : { payment: paymentArgs(p) };
  const op = new S.Contract(m.contracts.controller).call(
    method,
    ...specs.treasury.funcArgsToScVals(method, args),
  );
  if (
    t.operations.length !== 1 ||
    t.operations[0].type !== "invokeHostFunction" ||
    t.operations[0].func.toXDR("base64") !==
      op.body.invokeHostFunctionOp.hostFunction.toXDR("base64")
  )
    throw Error("Receipt is not the exact controller payment");
}
export async function prepareService(m, key, kind, method, args, rpc) {
  const account = await rpc.getAccount(key.publicKey());
  const tx = new S.TransactionBuilder(account, {
    fee: "10000",
    networkPassphrase: m.networkPassphrase,
  })
    .addOperation(
      new S.Contract(
        m.contracts[kind === "treasury" ? "controller" : "services"],
      ).call(method, ...specs[kind].funcArgsToScVals(method, args)),
    )
    .setTimeout(180)
    .build();
  const sim = await rpc.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim) || S.rpc.Api.isSimulationRestore(sim))
    throw Error("Service transaction rejected or restoration required");
  const built = assemble(tx, sim);
  let signed = built.transaction;
  signed.sign(key);
  if (built.feeBump) {
    signed = bump(signed, key);
    signed.sign(key);
  }
  return {
    hash: Buffer.from(signed.hash()).toString("hex"),
    envelope: signed.toXDR(),
  };
}
