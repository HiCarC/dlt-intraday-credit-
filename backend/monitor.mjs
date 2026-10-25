import * as S from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { derivePosition, indicativeApr } from "../lib/blend-view.mjs";
const specs = Object.fromEntries(
  ["treasury", "blendPool", "blendFixture"].map((k) => [
    k,
    new S.contract.Spec(
      JSON.parse(readFileSync(`frontend/src/generated/${k}-spec.json`)),
    ),
  ]),
);
export const serialize = (x) =>
  JSON.parse(
    JSON.stringify(x, (_, v) =>
      typeof v === "bigint"
        ? v.toString()
        : v instanceof Map
          ? Object.fromEntries(v)
          : v,
    ),
  );
export async function observe(m) {
  const rpc = new S.rpc.Server(m.rpcUrl);
  const read = async (id, method, args, abi) => {
    const tx = new S.TransactionBuilder(new S.Account(m.approver, "0"), {
      fee: "100",
      networkPassphrase: m.networkPassphrase,
    })
      .addOperation(
        new S.Contract(id).call(method, ...abi.funcArgsToScVals(method, args)),
      )
      .setTimeout(60)
      .build();
    const r = await rpc.simulateTransaction(tx);
    if (S.rpc.Api.isSimulationError(r) || !r.result)
      throw new Error("Monitor RPC read unavailable");
    let v = abi.funcResToNative(method, r.result.retval);
    if (v?.isOk) {
      if (!v.isOk()) throw new Error("Monitor contract read rejected");
      v = v.unwrap();
    }
    return v;
  };
  const [config, pool, positions, ledger, instance] = await Promise.all([
    read(m.contracts.controller, "config", {}, specs.treasury),
    read(m.contracts.pool, "get_config", {}, specs.blendPool),
    read(m.contracts.controller, "positions", {}, specs.treasury),
    rpc.getLatestLedger(),
    rpc.getContractData(
      m.contracts.pool,
      S.xdr.ScVal.scvLedgerKeyContractInstance(),
      S.rpc.Durability.Persistent,
    ),
  ]);
  const hash =
    instance.val.contractData.val.instance.executable.wasmHash.toString("hex");
  if (hash !== m.wasm.pool || pool.oracle !== m.contracts.services)
    throw new Error("Pinned pool code or configured oracle changed");
  const oracleDecimals = await read(
    pool.oracle,
    "decimals",
    {},
    specs.blendFixture,
  );
  const rows = await Promise.all(
    ["collateral", "usd", "usdt"].map(async (key) => {
      const asset = m.contracts[key];
      const [reserve, price] = await Promise.all([
        read(m.contracts.pool, "get_reserve", { asset }, specs.blendPool),
        read(
          pool.oracle,
          "lastprice",
          { asset: { tag: "Stellar", values: [asset] } },
          specs.blendFixture,
        ),
      ]);
      return { key, reserve, price, cash: 0n };
    }),
  );
  const derived = derivePosition(
    rows,
    positions,
    Number(ledger.closeTime),
    pool.status,
    config.paused,
    oracleDecimals,
  );
  const alerts = [];
  if (!derived.oracleUsable) alerts.push("oracle_unusable");
  if (derived.liquidatable) alerts.push("liquidation_exposure");
  if (![0, 1].includes(pool.status)) alerts.push("pool_not_active");
  if (config.paused) alerts.push("application_paused");
  return serialize({
    at: new Date().toISOString(),
    ledger: ledger.sequence,
    oracle: pool.oracle,
    poolStatus: pool.status,
    applicationPaused: config.paused,
    positions,
    health: derived.oracleUsable ? derived.health : null,
    alerts,
    debts: derived.rows
      .filter((r) => r.key !== "collateral")
      .map((r) => ({
        asset: m.contracts[r.key],
        amount: r.debt,
        indicativeApr: indicativeApr(r.reserve),
      })),
  });
}
export function startMonitor(store, manifest, interval = 30000) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      store.put("monitor", "latest", {
        available: true,
        lastSuccess: await observe(manifest),
      });
    } catch {
      const previous = store.get("monitor", "latest");
      store.put("monitor", "latest", {
        available: false,
        lastSuccess: previous?.lastSuccess ?? null,
        error: "Monitoring reads failed; no healthy-state inference",
        failedAt: new Date().toISOString(),
      });
    } finally {
      busy = false;
    }
  };
  tick();
  const timer = setInterval(tick, interval);
  timer.unref();
  return () => clearInterval(timer);
}
