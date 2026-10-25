import { requireTestnet } from "../lib/network-config.mjs";
requireTestnet();
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  S,
  server,
  view,
  tokenBalance,
  save,
  networkPassphrase,
} from "./network.mjs";
const [depositHash, drawHash, trustlineHash] = process.argv.slice(2);
if (![depositHash, drawHash].every((h) => /^[a-f0-9]{64}$/i.test(h ?? "")))
  throw Error(
    "Usage: node scripts/verify-freighter-final2.mjs DEPOSIT_HASH SUPPLIER_PAYMENT_HASH",
  );
const d = JSON.parse(readFileSync("deployments/freighter-final2.json", "utf8"));
const before = JSON.parse(
  readFileSync("deployments/freighter-final2-before.json", "utf8"),
);
const reader = S.Keypair.fromPublicKey(d.addresses.admin),
  receipts = [];
for (const [hash, method, amount] of [
  [depositHash, "deposit_collateral", 10_000_000_000n],
  [drawHash, "draw_to_supplier", 1_000_000_000n],
]) {
  const result = await server.getTransaction(hash);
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
  assert.equal(Buffer.from(invoke.functionName.bytes).toString("utf8"), method);
  const args = invoke.args.map((v) => S.scValToNative(v));
  assert.equal(args[0], d.addresses.borrower);
  assert.equal(args[method === "draw_to_supplier" ? 3 : 1], amount);
  if (method === "draw_to_supplier")
    assert.equal(args[1], d.addresses.supplier);
  receipts.push({
    hash,
    method,
    amount: String(amount),
    ledger: result.ledger,
    status: "SUCCESS",
    source: tx.source,
    contract: d.contracts.credit,
    signingMode: "Installed Freighter in Brave; native testnet confirmation",
  });
}
const position = await view(reader, d.contracts.credit, "position", {
  borrower: d.addresses.borrower,
});
assert.equal(position.debt_amount, 1_000_000_000n);
assert.equal(position.collateral_amount, 10_000_000_000n);
assert.equal(position.impaired, false);
const borrowerCash = await tokenBalance(
  reader,
  d.contracts.debt,
  d.addresses.borrower,
);
const supplierCash = await tokenBalance(
  reader,
  d.contracts.debt,
  d.addresses.supplier,
);
assert.equal(borrowerCash, BigInt(before.borrowerDebtBalance));
assert.equal(supplierCash, BigInt(before.supplierDebtBalance) + 1_000_000_000n);
const hash = createHash("sha256")
  .update(readFileSync("target/wasm32v1-none/release/rwa_credit_line.wasm"))
  .digest("hex");
assert.equal(
  (
    await server.getContractInstance(d.contracts.credit)
  ).executable.value.toString(),
  hash,
);
save("docs/evidence/final2-freighter.json", {
  completed: true,
  interfaceVersion: "final-2",
  network: "testnet",
  verifiedAt: new Date().toISOString(),
  wallet: d.addresses.borrower,
  contracts: d.contracts,
  creditWasmSha256: hash,
  receipts,
  before,
  after: { borrowerCash, supplierCash },
  position,
  trustlineHash,
});
console.log(
  "Verified current-build installed Freighter supplier payment and exact balances",
);
