import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  rpc,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  contract,
} from "@stellar/stellar-sdk";
import { validateDeployment, assertRpcNetwork } from "./network-config.mjs";

export async function verifyDeployment(d) {
  validateDeployment(d);
  const server = new rpc.Server(d.rpcUrl);
  await assertRpcNetwork(server, d);
  const executables = [];
  for (const [component, address] of Object.entries(d.contracts).filter(([k]) =>
    ["credit", "oracle", "collateral", "debt"].includes(k),
  )) {
    const instance = await server.getContractInstance(address);
    if (["credit", "oracle"].includes(component)) {
      const name =
        component === "credit" ? "rwa_credit_line" : "mock_nav_oracle";
      const expected = createHash("sha256")
        .update(readFileSync(`target/wasm32v1-none/release/${name}.wasm`))
        .digest("hex");
      if (
        instance.executable.type !== "contractExecutableWasm" ||
        instance.executable.value.toString() !== expected
      )
        throw new Error(`${component}: deployed WASM differs from this build`);
      executables.push({ component, address, wasmSha256: expected });
    } else {
      if (instance.executable.type !== "contractExecutableStellarAsset")
        throw new Error(`${component} must be a native SAC`);
      executables.push({ component, address, type: "StellarAsset" });
    }
  }
  const source = await server.getAccount(d.addresses.admin);
  async function read(id, method, args = []) {
    const tx = new TransactionBuilder(source, {
      fee: "100",
      networkPassphrase: d.networkPassphrase,
    })
      .addOperation(new Contract(id).call(method, ...args))
      .setTimeout(60)
      .build();
    const simulation = await server.simulateTransaction(tx);
    if (
      rpc.Api.isSimulationError(simulation) ||
      rpc.Api.isSimulationRestore(simulation) ||
      !simulation.result
    )
      throw new Error(`${method}: state unavailable or restoration required`);
    return simulation.result.retval;
  }
  const spec = new contract.Spec(
    JSON.parse(readFileSync("frontend/src/generated/credit-spec.json", "utf8")),
  );
  const config = spec.funcResToNative(
    "config",
    await read(d.contracts.credit, "config"),
  );
  for (const [field, expected] of Object.entries({
    admin: d.addresses.admin,
    borrower: d.addresses.borrower,
    collateral_issuer: d.addresses.rwaIssuer,
    debt_issuer: d.addresses.usdIssuer,
    collateral_asset: d.contracts.collateral,
    debt_asset: d.contracts.debt,
    oracle: d.contracts.oracle,
  }))
    if (config[field] !== expected)
      throw new Error(`Onchain ${field} differs from the manifest`);
  if (!d.risk) throw new Error("Deployment must record its risk configuration");
  for (const [field, value] of Object.entries(config.risk))
    if (String(d.risk[field]) !== String(value))
      throw new Error(`Onchain risk.${field} differs from manifest`);
  for (const asset of [d.contracts.collateral, d.contracts.debt])
    if (Number(scValToNative(await read(asset, "decimals"))) !== 7)
      throw new Error("Both assets must use seven decimals");
  const position = spec.funcResToNative(
    "position",
    await read(d.contracts.credit, "position", [
      nativeToScVal(d.addresses.borrower, { type: "address" }),
    ]),
  );
  if (position?.isOk && !position.isOk())
    throw new Error("Position unavailable");
  return {
    verifiedAt: new Date().toISOString(),
    network: d.network,
    interfaceVersion: "final-2",
    executables,
    configurationMatches: true,
  };
}
