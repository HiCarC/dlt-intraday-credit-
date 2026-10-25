import { requireTestnet } from "../lib/network-config.mjs";
requireTestnet();
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { S, view, tokenBalance, save } from "./network.mjs";
const fixture = process.argv[2] ?? "final2-probe";
const path = `deployments/${fixture}-final2.json`;
const before = JSON.parse(readFileSync(path, "utf8"));
const reader = S.Keypair.fromPublicKey(before.addresses.admin);
const beforeLiquidity = await tokenBalance(
  reader,
  before.contracts.debt,
  before.contracts.credit,
);
const beforePosition = await view(reader, before.contracts.credit, "position", {
  borrower: before.addresses.borrower,
});
const stages = [];
for (const stage of [
  "00-accounts",
  "10-assets",
  "20-deploy",
  "30-authorize",
  "30-authorize",
]) {
  const output = execFileSync("bash", ["scripts/setup.sh", stage, fixture], {
    encoding: "utf8",
    maxBuffer: 5 * 1024 * 1024,
  });
  stages.push({ stage, output });
  console.log(`Passed setup stage ${stage}`);
}
const after = JSON.parse(readFileSync(path, "utf8"));
assert.deepEqual(after.contracts, before.contracts);
assert.deepEqual(after.addresses, before.addresses);
assert.equal(
  await tokenBalance(reader, after.contracts.debt, after.contracts.credit),
  beforeLiquidity,
);
assert.deepEqual(
  await view(reader, after.contracts.credit, "position", {
    borrower: after.addresses.borrower,
  }),
  beforePosition,
);
save(`docs/evidence/setup-idempotence-${Date.now()}/manifest.json`, {
  completed: true,
  interfaceVersion: "final-2",
  network: "testnet",
  fixture,
  contracts: after.contracts,
  position: beforePosition,
  liquidity: beforeLiquidity,
  stages,
});
console.log(
  "Idempotent setup preserved contract identities, position and vault funding",
);
