// Curates actual assertions/receipts; no seeds, private DB data or OAuth tokens are read.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { S, server, save } from "./network.mjs";
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const manifest = read(process.env.TREASURY_MANIFEST ?? "deployments/blend-product-testnet.json"),
  wallet = read("deployments/treasury-wallet-testnet.json");
const cli = read("evidence/treasury-testnet-latest.json"),
  browser = read("evidence/treasury-browser.json"),
  auction = read("evidence/treasury-auction.json"),
  native = read("evidence/treasury-native-freighter.json"),
  approvals = read("evidence/treasury-native-approvals.json"),
  local = read("deployments/local-checks.json"),
  readonly = read("evidence/treasury-readonly.json"),
  rollback = read("evidence/treasury-rollback.json");
assert(
  cli.passed &&
    browser.passed &&
    auction.passed &&
    local.passed &&
    readonly.passed &&
    rollback.passed,
);
const hashes = [
  ...cli.receipts,
  ...browser.hashes.map((hash) => ({ hash })),
  ...auction.receipts,
  ...native.receipts,
  ...approvals.receipts,
  ...rollback.receipts,
]
  .filter((r) => r.hash)
  .map((r) => ({
    hash: r.hash,
    expected: r.expectedRollback ? "FAILED" : "SUCCESS",
  }));
const verified = [];
for (let i = 0; i < hashes.length; i += 4) {
  const results = await Promise.allSettled(
    hashes.slice(i, i + 4).map(async ({ hash, expected }) => {
      const r = await server.getTransaction(hash);
      assert.equal(r.status, expected, `Receipt not confirmed: ${hash}`);
      return {
        hash,
        ledger: r.ledger,
        status: r.status,
        ...(expected === "FAILED"
          ? {
              resultXdr: r.resultXdr.toXDR("base64"),
              diagnostics: (r.diagnosticEventsXdr ?? [])
                .map((x) =>
                  JSON.parse(
                    JSON.stringify(x, (_, v) =>
                      typeof v === "bigint" ? v.toString() : v,
                    ),
                  ),
                )
                .filter((x) =>
                  x.event?.body?.v0?.topics?.some((t) => t.symbol === "error"),
                ),
            }
          : {}),
      };
    }),
  );
  for (const r of results) {
    if (r.status === "rejected") throw r.reason;
    verified.push(r.value);
  }
}
const identities = [];
for (const [address, expected] of [
  [manifest.contracts.controller, manifest.wasm.controller],
  [manifest.contracts.pool, manifest.wasm.pool],
  [manifest.contracts.services, manifest.wasm.services],
  [wallet.contracts.controller, wallet.wasm.controller],
  [auction.controller, auction.wasm],
]) {
  const r = await server.getContractData(
    address,
    S.xdr.ScVal.scvLedgerKeyContractInstance(),
    S.rpc.Durability.Persistent,
  );
  const actual =
    r.val.contractData.val.instance.executable.wasmHash.toString("hex");
  assert.equal(actual, expected);
  identities.push({ address, wasmHash: actual, verified: true });
}
const matrix = read("evidence/treasury-mainnet-discovery.json");
save("evidence/treasury-verification.json", {
  at: new Date().toISOString(),
  network: "testnet",
  engineeringChecksPassed: true,
  productionEnabled: false,
  contracts: manifest.contracts,
  wasm: manifest.wasm,
  identities,
  verifiedReceipts: verified,
  scenarios: {
    cliBothSyntheticDebtRoutes: {
      passed: true,
      evidence: "treasury-testnet-latest.json",
    },
    executedRecipientTransferRollback: {
      passed: true,
      evidence: "treasury-rollback.json",
      failureStage: "ledger execution, after a valid simulation",
    },
    automatedBrowser: {
      passed: true,
      evidence: "treasury-browser.json",
      signing: "test wallet adapter, not native extension",
    },
    externalBlendAuction: {
      passed: true,
      evidence: "treasury-auction.json",
      commercialLiquidationDemandProven: false,
    },
    readonlyWithdrawalQuote: {
      passed: true,
      evidence: "treasury-readonly.json",
    },
    nativeFreighter: {
      completedFlow: false,
      evidence: "treasury-native-freighter.json",
      verified: ["synthetic trustlines", "collateral supply"],
      pending: [
        "supplier payment in both synthetic assets",
        "accrued repayment",
        "withdrawal",
        "native approver signature",
      ],
      blocker:
        "Another session is actively controlling the same Brave/Freighter window; exclusive access requested.",
    },
  },
  localChecks: "../deployments/local-checks.json",
  discovery: {
    at: matrix.at,
    productionRoutes: { USDC: "blocked", USDT0: "blocked" },
    evidence: "treasury-mainnet-discovery.json",
  },
  externalDependencies: [
    "formal Fed collateral eligibility and pledge/custody evidence",
    "issuer and custodian agreements",
    "active compatible funded real-asset pools",
    "permission-compatible liquidation exit",
    "authorized Xero connection and live provider testing",
    "production security and operational review",
    "private judge access and customer feedback",
  ],
});
console.log(
  `Verified ${verified.filter((r) => r.status === "SUCCESS").length} successful receipts, ${verified.filter((r) => r.status === "FAILED").length} expected execution failure and ${identities.length} deployed code identities. Native payment/approval completion remains pending exclusive wallet access.`,
);
