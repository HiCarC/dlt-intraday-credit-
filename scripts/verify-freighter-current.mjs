import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  S,
  server,
  view,
  tokenBalance,
  save,
  networkPassphrase,
} from "./network.mjs";
const read = (name) => JSON.parse(readFileSync(`deployments/${name}`, "utf8"));
const d = read("freighter.json"),
  claims = read("freighter-current-receipts.json"),
  before = read("freighter-before.json"),
  beforeRelease = read("freighter-before-release.json");
const k = S.Keypair.fromPublicKey(d.addresses.admin);
const receipts = [];
for (const claim of claims) {
  const result = await server.getTransaction(claim.hash);
  assert.equal(result.status, "SUCCESS");
  const envelope = S.TransactionBuilder.fromXDR(
    result.envelopeXdr.toXDR("base64"),
    networkPassphrase,
  );
  const tx = envelope.innerTransaction ?? envelope;
  assert.equal(tx.source, d.addresses.borrower);
  assert.equal(tx.operations.length, 1);
  const invoke = tx.operations[0].func.invokeContract;
  assert.equal(
    S.Address.fromScAddress(invoke.contractAddress).toString(),
    d.contracts.credit,
  );
  assert.equal(
    Buffer.from(invoke.functionName.bytes).toString("utf8"),
    claim.method,
  );
  const args = invoke.args.map((v) => S.scValToNative(v));
  assert.equal(args[0], d.addresses.borrower);
  if (claim.amount)
    assert.equal(
      args[claim.method === "draw_to_supplier" ? 3 : 1],
      BigInt(claim.amount),
    );
  if (claim.method === "draw_to_supplier")
    assert.equal(args[1], d.addresses.supplier);
  receipts.push({
    ...claim,
    source: tx.source,
    contract: d.contracts.credit,
    ledger: result.ledger,
    status: result.status,
    signingMode: "Installed Freighter 5.49.0 in Brave; native UI confirmation",
  });
}
const p = await view(k, d.contracts.credit, "position", {
  borrower: d.addresses.borrower,
});
assert.equal(p.collateral_amount, 0n);
assert.equal(p.debt_amount, 0n);
assert.equal(p.impaired, true);
assert.equal(await view(k, d.contracts.credit, "release_approved"), false);
const borrowerDebtBalance = await tokenBalance(
  k,
  d.contracts.debt,
  d.addresses.borrower,
);
const supplierDebtBalance = await tokenBalance(
  k,
  d.contracts.debt,
  d.addresses.supplier,
);
const borrowerCollateralBalance = await tokenBalance(
  k,
  d.contracts.collateral,
  d.addresses.borrower,
);
assert.equal(
  borrowerDebtBalance,
  BigInt(before.borrowerDebtBalance) - 1000000000n,
);
assert.equal(
  supplierDebtBalance,
  BigInt(before.supplierDebtBalance) + 1000000000n,
);
assert.equal(
  borrowerCollateralBalance,
  BigInt(beforeRelease.collateral) + 10000000000n,
);
const creditWasmSha256 = createHash("sha256")
  .update(readFileSync("target/wasm32v1-none/release/rwa_credit_line.wasm"))
  .digest("hex");
const instance = await server.getContractInstance(d.contracts.credit);
assert.equal(instance.executable.value.toString(), creditWasmSha256);
save("deployments/freighter-recovery-evidence.json", {
  verifiedAt: new Date().toISOString(),
  completed: false,
  borrowerFlowCompleted: true,
  borrowerRecoveryCompleted: true,
  adminExtensionCompleted: false,
  remaining:
    "Real extension admin approval awaits the user's second account. Admin/issuer incident actions in this fixture were signed through the local CLI, not Freighter.",
  contracts: d.contracts,
  creditWasmSha256,
  wallet: d.addresses.borrower,
  receipts,
  adminCliEvidence: "deployments/freighter-recovery-admin-cli.json",
  scenario:
    "Real-wallet deposit, supplier payment 100, repay 100, normal withdrawal; a separate deposit then vault revocation, CLI reconciliation/reauthorization/approval, and real-wallet recovery withdrawal. Debt was zero before this incident. Repayment during impairment is separately verified in the combined CLI and browser-adapter suites.",
  before,
  after: {
    borrowerDebtBalance,
    supplierDebtBalance,
    borrowerCollateralBalance,
  },
  finalPosition: p,
});
console.log(
  `Verified ${receipts.length} real Freighter transactions, source/method/amount, supplier payment accounting, recovery transfer, consumed approval, retained impairment, and deployed code hash. Admin-extension coverage remains pending.`,
);
