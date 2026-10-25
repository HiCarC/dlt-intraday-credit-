// Administrative fixture actions use local testnet keys, not the real extension.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { S, call, view, sac, save, evidence } from "./network.mjs";
const d = JSON.parse(readFileSync("deployments/freighter.json", "utf8"));
const secrets = JSON.parse(readFileSync(".demo-secrets/keys.json", "utf8"));
const key = (role) => S.Keypair.fromSecret(secrets[role]);
assert.equal(
  d.addresses.admin,
  key("admin").publicKey(),
  "Use the local-admin borrower fixture",
);
const p = await view(key("admin"), d.contracts.credit, "position", {
  borrower: d.addresses.borrower,
});
assert.equal(p.debt_amount, 0n);
assert.equal(p.collateral_amount, 1000n * 10000000n);
assert.equal(p.impaired, false);
await sac(key("rwaIssuer"), d.contracts.collateral, "set_authorized", [
  S.nativeToScVal(d.contracts.credit, { type: "address" }),
  S.nativeToScVal(false),
]);
await call(key("admin"), d.contracts.credit, "reconcile_collateral");
const impaired = await view(key("admin"), d.contracts.credit, "position", {
  borrower: d.addresses.borrower,
});
assert.equal(impaired.impaired, true);
await sac(key("rwaIssuer"), d.contracts.collateral, "set_authorized", [
  S.nativeToScVal(d.contracts.credit, { type: "address" }),
  S.nativeToScVal(true),
]);
await call(key("admin"), d.contracts.credit, "approve_collateral_release");
assert.equal(
  await view(key("admin"), d.contracts.credit, "release_approved"),
  true,
);
save("deployments/freighter-recovery-admin-cli.json", {
  completed: true,
  completedAt: new Date().toISOString(),
  contracts: d.contracts,
  signingMode:
    "Local CLI testnet issuer and admin; NOT real Freighter admin signing",
  positionBeforeRelease: impaired,
  actions: evidence,
});
console.log(
  "CLI incident/release approval complete. Borrower must now sign withdraw_recovered_collateral in real Freighter.",
);
