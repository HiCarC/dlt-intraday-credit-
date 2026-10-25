// Extend or restore only explicitly identified ledger keys. Never creates business records.
import { readFileSync } from "node:fs";
import { S, server, submit, save, evidence } from "./network.mjs";
const path = process.argv[2] ?? "deployments/interactive-final2.json";
const d = JSON.parse(readFileSync(path, "utf8"));
if (d.interfaceVersion !== "final-2") throw Error("Use a final-2 manifest");
const secrets = JSON.parse(
  readFileSync(".demo-secrets/final2-keys.json", "utf8"),
);
const key = S.Keypair.fromSecret(secrets.admin);
const restore = process.argv.includes("--restore");
const invoices = [
  ...(d.invoiceRefs ?? []),
  ...process.argv.filter((x) => /^[a-f0-9]{64}$/i.test(x)),
];
const keys = [];
const persistent = (tag, ...values) =>
  S.xdr.LedgerKey.contractData(
    new S.xdr.LedgerKeyContractData({
      contract: new S.Address(d.contracts.credit).toScAddress(),
      key: S.xdr.ScVal.scvVec([S.xdr.ScVal.scvSymbol(tag), ...values]),
      durability: S.xdr.ContractDataDurability.persistent,
    }),
  );
for (const id of Object.values(d.contracts)) {
  const instance = S.xdr.LedgerKey.contractData(
    new S.xdr.LedgerKeyContractData({
      contract: new S.Address(id).toScAddress(),
      key: S.xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: S.xdr.ContractDataDurability.persistent,
    }),
  );
  keys.push(instance);
  // If the instance is archived, restore it before discovering its code hash.
  if (restore)
    await submit(
      key,
      [S.Operation.restoreFootprint({})],
      true,
      `restore instance ${id}`,
      new S.SorobanDataBuilder().setReadWrite([instance]).build(),
    );
  const r = await server.getLedgerEntries(instance);
  if (!r.entries.length)
    throw Error(`Unavailable instance ${id}; rerun with --restore`);
  const hash =
    r.entries[0].val.toJSON().contract_data.val.contract_instance.executable
      .wasm;
  if (hash)
    keys.push(
      S.xdr.LedgerKey.contractCode(
        new S.xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, "hex") }),
      ),
    );
}
keys.push(persistent("Position"));
for (const owner of [d.addresses.supplier])
  keys.push(
    persistent("Supplier", S.nativeToScVal(owner, { type: "address" })),
  );
for (const owner of [d.addresses.liquidator, d.addresses.issuerDenied])
  keys.push(
    persistent("Liquidator", S.nativeToScVal(owner, { type: "address" })),
  );
for (const arg of process.argv.filter((x) => x.startsWith("--liquidator="))) {
  const owner = arg.slice("--liquidator=".length);
  if (!S.StrKey.isValidEd25519PublicKey(owner))
    throw Error("Invalid explicit liquidator address");
  keys.push(
    persistent("Liquidator", S.nativeToScVal(owner, { type: "address" })),
  );
}
for (const ref of new Set(invoices))
  keys.push(
    persistent("Invoice", S.xdr.ScVal.scvBytes(Buffer.from(ref, "hex"))),
  );
// Discover SAC balance keys through simulation rather than assuming native SAC storage layout.
for (const asset of [d.contracts.collateral, d.contracts.debt]) {
  const operation = new S.Contract(asset).call(
    "balance",
    S.nativeToScVal(d.contracts.credit, { type: "address" }),
  );
  async function simulateBalance() {
    const account = await server.getAccount(key.publicKey());
    const tx = new S.TransactionBuilder(account, {
      fee: "100",
      networkPassphrase: d.networkPassphrase,
    })
      .addOperation(operation)
      .setTimeout(60)
      .build();
    return server.simulateTransaction(tx);
  }
  let simulation = await simulateBalance();
  if (S.rpc.Api.isSimulationError(simulation)) throw Error(simulation.error);
  if (S.rpc.Api.isSimulationRestore(simulation)) {
    if (!restore)
      throw Error("SAC balance restoration required; rerun with --restore");
    await submit(
      key,
      [operation],
      true,
      "restore and access SAC vault balance",
    );
    simulation = await simulateBalance();
    if (
      S.rpc.Api.isSimulationError(simulation) ||
      S.rpc.Api.isSimulationRestore(simulation)
    )
      throw Error("SAC balance remains unavailable after restoration");
  }
  const footprint = simulation.transactionData.build().resources.footprint;
  keys.push(
    ...[...footprint.readOnly, ...footprint.readWrite].filter((k) =>
      ["contractData", "contractCode"].includes(k.type),
    ),
  );
}
const unique = [...new Map(keys.map((k) => [k.toXDR("base64"), k])).values()];
const configKey = S.xdr.LedgerKey.configSetting(
  new S.xdr.LedgerKeyConfigSetting({
    configSettingId: S.xdr.ConfigSettingId.configSettingStateArchival,
  }),
);
const config = await server.getLedgerEntries(configKey);
const max =
  config.entries[0].val.toJSON().config_setting.state_archival.max_entry_ttl;
const target = Math.min(1_555_200, max - 1);
if (restore)
  await submit(
    key,
    [S.Operation.restoreFootprint({})],
    true,
    "restore explicit persistent/code footprint",
    new S.SorobanDataBuilder().setReadWrite(unique).build(),
  );
// Filter absent, never-created approval/invoice records only for extension. No records are created.
const found = await server.getLedgerEntries(...unique);
const present = new Set(found.entries.map((e) => e.key.toXDR("base64")));
const live = unique.filter((k) => present.has(k.toXDR("base64")));
if (!live.length) throw Error("No live entries found; use --restore");
await submit(
  key,
  [S.Operation.extendFootprintTtl({ extendTo: target })],
  true,
  "extend standalone instance/code/position/approvals/invoices",
  new S.SorobanDataBuilder().setReadOnly(live).build(),
);
save(`docs/evidence/maintenance-${Date.now()}/manifest.json`, {
  completed: true,
  network: "testnet",
  fixture: path,
  target,
  threshold: Math.floor(target / 3),
  explicitKeys: unique.map((k) => k.toXDR("base64")),
  actions: evidence,
});
