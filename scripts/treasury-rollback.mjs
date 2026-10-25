// Real testnet failure after a successful quote: remove a dedicated recipient's
// empty trustline, then submit the already signed Soroban payment envelope.
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import {
  S,
  server,
  networkPassphrase,
  operation,
  submit,
  call,
  view,
  tokenBalance,
  save,
  evidence,
} from "./network.mjs";
import { assemble, bump } from "../lib/assemble.mjs";
const m = JSON.parse(readFileSync(process.env.TREASURY_MANIFEST ?? "deployments/blend-product-testnet.json")),
  secrets = JSON.parse(readFileSync(".demo-secrets/blend-product-keys.json"));
const business = S.Keypair.fromSecret(secrets.borrower),
  approver = S.Keypair.fromSecret(secrets.admin),
  recipient = S.Keypair.random();
const U = 10000000n;
const asset = new S.Asset(m.assets.usd.code, m.assets.usd.issuer);
let failedHash,
  passed = false,
  checks = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const funded = await fetch(
    `https://friendbot.stellar.org/?addr=${recipient.publicKey()}`,
  );
  assert(funded.ok, "Testnet recipient funding failed");
  await submit(
    recipient,
    [S.Operation.changeTrust({ asset })],
    false,
    "dedicated rollback recipient trustline",
  );
  await call(
    business,
    m.contracts.controller,
    "supply",
    { amount: 1000n * U },
    "treasury",
  );
  const p = {
    business: m.business,
    controller: m.contracts.controller,
    pool: m.contracts.pool,
    network: S.hash(Buffer.from(networkPassphrase)),
    recipient: recipient.publicKey(),
    asset: m.contracts.usd,
    amount: 100n * U,
    invoice: randomBytes(32),
    version: 1,
    expires: BigInt((await server.getLatestLedger()).closeTime) + 600n,
    nonce: randomBytes(32),
  };
  await call(
    approver,
    m.contracts.controller,
    "approve_payment",
    { payment: p },
    "treasury",
  );
  const account = await server.getAccount(business.publicKey());
  const tx = new S.TransactionBuilder(account, {
    networkPassphrase,
    fee: "10000",
  })
    .addOperation(
      operation(m.contracts.controller, "pay", { payment: p }, "treasury"),
    )
    .setTimeout(180)
    .build();
  const sim = await server.simulateTransaction(tx);
  assert(
    !S.rpc.Api.isSimulationError(sim),
    "Initial payment simulation must succeed",
  );
  const built = assemble(tx, sim);
  let prepared = built.transaction;
  prepared.sign(business);
  if (built.feeBump) {
    prepared = bump(prepared, business);
    prepared.sign(business);
  }
  // No existing supplier or token balance is changed. This account is test-only.
  await submit(
    recipient,
    [S.Operation.changeTrust({ asset, limit: "0" })],
    false,
    "remove empty recipient trustline after quote",
  );
  const before = await view(
      approver,
      m.contracts.controller,
      "positions",
      {},
      "treasury",
    ),
    cash = await tokenBalance(approver, m.contracts.usd, m.contracts.pool);
  failedHash = Buffer.from(prepared.hash()).toString("hex");
  const sent = await server.sendTransaction(prepared);
  assert.notEqual(
    sent.status,
    "ERROR",
    "Expected ledger execution, not envelope rejection",
  );
  let result;
  for (let i = 0; i < 60; i++) {
    result = await server.getTransaction(failedHash);
    if (["SUCCESS", "FAILED"].includes(result.status)) break;
    await sleep(1000);
  }
  assert.equal(result.status, "FAILED");
  const resultJson = JSON.stringify(result.resultXdr, (_, v) =>
    typeof v === "bigint" ? v.toString() : v,
  );
  const failure = JSON.parse(resultJson);
  assert(
    failure.result?.tx_failed?.some(
      (op) => op.op_inner?.invoke_host_function === "trapped",
    ),
    "Expected an executed contract trap, not a bad sequence or preflight rejection",
  );
  const diagnostics = (result.diagnosticEventsXdr ?? []).map((x) =>
    JSON.parse(
      JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
    ),
  );
  assert(
    JSON.stringify(diagnostics).includes(
      "trustline entry is missing for account",
    ),
    "Expected the final supplier transfer to fail",
  );
  assert.deepEqual(
    await view(approver, m.contracts.controller, "positions", {}, "treasury"),
    before,
  );
  assert.equal(
    await tokenBalance(approver, m.contracts.usd, m.contracts.pool),
    cash,
  );
  assert.equal(
    await view(
      approver,
      m.contracts.controller,
      "invoice_used",
      { invoice: p.invoice },
      "treasury",
    ),
    false,
  );
  evidence.push({
    label: "supplier transfer fails at ledger execution after valid quote",
    hash: failedHash,
    ledger: result.ledger,
    status: "FAILED",
    expectedRollback: true,
  });
  await submit(
    recipient,
    [S.Operation.changeTrust({ asset })],
    false,
    "restore dedicated recipient trustline",
  );
  await call(
    business,
    m.contracts.controller,
    "pay",
    { payment: p },
    "treasury",
  );
  assert.equal(
    await tokenBalance(approver, m.contracts.usd, recipient.publicKey()),
    100n * U,
  );
  await call(
    business,
    m.contracts.controller,
    "repay",
    { asset: m.contracts.usd, max_amount: 110n * U, close: true },
    "treasury",
  );
  await call(
    business,
    m.contracts.controller,
    "withdraw",
    { amount: 1000n * U },
    "treasury",
  );
  checks = {
    validSimulationBeforeRecipientChange: true,
    ledgerExecutionFailed: true,
    blendPositionUnchanged: true,
    poolCashUnchanged: true,
    invoiceNotConsumed: true,
    sameApprovalSucceededAfterTrustlineRestored: true,
    finalDebt: await view(
      approver,
      m.contracts.controller,
      "debt",
      { asset: m.contracts.usd },
      "treasury",
    ),
  };
  passed = true;
} finally {
  save("evidence/treasury-rollback.json", {
    at: new Date().toISOString(),
    passed,
    scope:
      "Actual testnet execution failure after a valid simulation, followed by successful retry only after confirmed failure and restored recipient trustline. Synthetic asset, dedicated recipient account.",
    controller: m.contracts.controller,
    recipient: recipient.publicKey(),
    failedHash,
    checks,
    receipts: evidence,
  });
}
