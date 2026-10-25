// Deploy only the two standalone contracts against explicitly supplied existing SACs.
// No faucet, asset minting, trustline changes, liquidity movement or auto-publication.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import {
  rpc,
  Contract,
  TransactionBuilder,
  scValToNative,
} from "@stellar/stellar-sdk";
import {
  validateDeployment,
  assertRpcNetwork,
} from "../lib/network-config.mjs";
import { operatorKey } from "../lib/operator.mjs";
import { verifyDeployment } from "../lib/deployment-verification.mjs";

const filename = process.argv[2];
if (!filename)
  throw new Error(
    "Usage: pnpm deploy:configured config.json [--execute]. Without --execute, validates configuration and network without submitting.",
  );
const input = JSON.parse(readFileSync(filename, "utf8"));
const profile = validateDeployment(input, false);
if (!/^[a-z0-9-]+$/.test(input.fixture ?? ""))
  throw new Error("Use a lowercase fixture name");
const requiredRisk = {
  max_ltv_bps: "8000",
  liquidation_threshold_bps: "9000",
  liquidation_bonus_bps: "200",
  nav_max_age_seconds: "3600",
  nav_max_deviation_bps: "2000",
  initial_nav_anchor: "10000000",
};
for (const [name, value] of Object.entries(requiredRisk))
  if (String(input.risk?.[name]) !== value)
    throw new Error(
      `This release requires the final-2 risk value ${name}=${value}`,
    );
const server = new rpc.Server(profile.rpcUrl);
await assertRpcNetwork(server, profile);
const source = await server.getAccount(input.addresses.admin);
for (const kind of ["collateral", "debt"]) {
  const instance = await server.getContractInstance(input.contracts[kind]);
  if (instance.executable.type !== "contractExecutableStellarAsset")
    throw new Error(`${kind} must be a deployed native SAC`);
  const tx = new TransactionBuilder(source, {
    fee: "100",
    networkPassphrase: profile.networkPassphrase,
  })
    .addOperation(new Contract(input.contracts[kind]).call("decimals"))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (
    rpc.Api.isSimulationError(sim) ||
    rpc.Api.isSimulationRestore(sim) ||
    !sim.result ||
    Number(scValToNative(sim.result.retval)) !== 7
  )
    throw new Error(`${kind} must be available and use seven decimals`);
}
const wasmSha256 = Object.fromEntries(
  ["rwa_credit_line", "mock_nav_oracle"].map((name) => [
    name,
    createHash("sha256")
      .update(readFileSync(`target/wasm32v1-none/release/${name}.wasm`))
      .digest("hex"),
  ]),
);
console.log(
  `Validated ${profile.network} RPC, funded admin account, asset identities and seven-decimal SACs.`,
);
if (!process.argv.includes("--execute")) {
  console.log(
    "Preflight only. No transaction signed or submitted. --execute deploys contracts using the configured admin signer.",
  );
} else {
  process.env.STELLAR_NETWORK = profile.network;
  process.env.STELLAR_RPC_URL = profile.rpcUrl;
  const { deploy, save, evidence } = await import("./network.mjs");
  const key = operatorKey(input, "admin");
  const output = `deployments/${input.fixture}-${profile.network}-final2.json`;
  const checkpoint = `${output}.checkpoint`;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ input, wasmSha256 }))
    .digest("hex");
  let contracts = {
    collateral: input.contracts.collateral,
    debt: input.contracts.debt,
  };
  if (existsSync(checkpoint)) {
    const saved = JSON.parse(readFileSync(checkpoint, "utf8"));
    if (saved.fingerprint !== fingerprint)
      throw new Error(
        "Deployment input/build changed; use a fresh fixture name",
      );
    contracts = saved.contracts;
  }
  if (existsSync(output)) {
    const saved = JSON.parse(readFileSync(output, "utf8"));
    if (saved.deploymentFingerprint !== fingerprint)
      throw new Error("Existing deployment differs; use a fresh fixture name");
    await verifyDeployment(saved);
    console.log(`Existing deployment verified: ${output}`);
  } else {
    const persist = () => {
      mkdirSync(dirname(checkpoint), { recursive: true });
      writeFileSync(
        checkpoint,
        JSON.stringify({ fingerprint, contracts }, null, 2) + "\n",
      );
    };
    if (!contracts.oracle) {
      contracts.oracle = await deploy(key, "oracle", {
        admin: input.addresses.admin,
      });
      persist();
    }
    if (!contracts.credit) {
      contracts.credit = await deploy(key, "credit", {
        config: {
          admin: input.addresses.admin,
          borrower: input.addresses.borrower,
          collateral_asset: contracts.collateral,
          collateral_issuer: input.addresses.rwaIssuer,
          debt_asset: contracts.debt,
          debt_issuer: input.addresses.usdIssuer,
          oracle: contracts.oracle,
          risk: {
            ...input.risk,
            nav_max_age_seconds: BigInt(input.risk.nav_max_age_seconds),
            initial_nav_anchor: BigInt(input.risk.initial_nav_anchor),
          },
        },
      });
      persist();
    }
    const result = {
      ...input,
      ...profile,
      contracts,
      createdAt: new Date().toISOString(),
      wasmSha256,
      deploymentFingerprint: fingerprint,
    };
    await verifyDeployment(result);
    save(output, result);
    save(`docs/evidence/configured-deploy-${Date.now()}/manifest.json`, {
      network: profile.network,
      deployment: output,
      actions: evidence,
      wasmSha256,
    });
    console.log(
      `Deployed and verified: ${output}. Complete issuer authorization, approvals, NAV acceptance and liquidity funding before use; publish the manifest separately.`,
    );
  }
}
