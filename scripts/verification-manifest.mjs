import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { save } from "./network.mjs";
const read = (name) => JSON.parse(readFileSync(`deployments/${name}`, "utf8"));
const file = readdirSync("deployments")
  .filter((name) => /^evidence-all-\d+\.json$/.test(name))
  .sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))[0];
const full = read(file),
  local = read("local-checks.json"),
  code = read("code-verification.json"),
  browser = read("browser-evidence.json");
assert.equal(full.completed, true, "Latest combined run must complete");
assert.equal(local.passed, true, "Local checks must pass");
assert.equal(browser.completed, true, "Current browser run must complete");
assert.deepEqual(browser.browserErrors, []);
const rustSummary = local.checks
  .find((x) => x.command.startsWith("cargo test"))
  .summary.join("\n");
const rustPassed = [
  ...rustSummary.matchAll(/test result: ok\. (\d+) passed/g),
].reduce((total, match) => total + Number(match[1]), 0);
const uiSummary = local.checks
  .find((x) => x.command.includes("test:ui-logic"))
  .summary.join("\n");
const uiPassed = Number(uiSummary.match(/pass (\d+)/)?.[1]);
assert.ok(rustPassed > 0 && uiPassed > 0);
for (const fixture of [
  "interactive",
  "payments",
  "freeze",
  "clawback",
  "oracle",
  "browser",
]) {
  const d = read(`${fixture}.json`);
  for (const component of ["credit", "oracle"])
    assert.ok(
      code.executables.some(
        (x) =>
          x.fixture === fixture &&
          x.address === d.contracts[component] &&
          x.wasmSha256 ===
            local.wasmSha256[
              component === "credit" ? "rwa_credit_line" : "mock_nav_oracle"
            ],
      ),
    );
}
assert.equal(browser.contracts.credit, read("browser.json").contracts.credit);
let realWallet;
try {
  const evidence = read("freighter-recovery-evidence.json");
  const d = read("freighter.json");
  realWallet =
    evidence.borrowerFlowCompleted &&
    evidence.borrowerRecoveryCompleted &&
    evidence.contracts.credit === d.contracts.credit &&
    evidence.creditWasmSha256 === local.wasmSha256.rwa_credit_line
      ? {
          status: evidence.adminExtensionCompleted
            ? "passed"
            : "partial: borrower and recovery withdrawal passed; real-extension admin approval pending",
          evidence: "deployments/freighter-recovery-evidence.json",
          ...evidence,
        }
      : undefined;
} catch {
  /* Historical evidence is not current-build verification. */
}
if (!realWallet)
  realWallet = {
    status: "not yet completed for current build",
    historicalEvidence: "deployments/freighter-evidence.json",
    remaining:
      "Repeat real Freighter borrower flow and recovery approval/release with separate signing accounts. No current-build real-wallet pass is claimed.",
  };
// Admin and borrower extension coverage deliberately use separate fixtures.
try {
  const adminEvidence = read("freighter-admin-evidence.json");
  const adminFixture = read("freighter-admin.json");
  if (
    realWallet.borrowerFlowCompleted &&
    realWallet.borrowerRecoveryCompleted &&
    adminEvidence.completed &&
    adminEvidence.creditWasmSha256 === local.wasmSha256.rwa_credit_line &&
    adminEvidence.contracts.credit === adminFixture.contracts.credit &&
    adminEvidence.admin === adminFixture.addresses.admin &&
    adminEvidence.admin !== adminFixture.addresses.borrower
  ) {
    realWallet = {
      ...realWallet,
      status:
        "passed: real extension borrower and admin roles verified on separate fixtures",
      completed: true,
      adminExtensionCompleted: true,
      adminEvidence: "deployments/freighter-admin-evidence.json",
      adminFixture: adminFixture.contracts.credit,
      coverageScope:
        "Same real Freighter account exercised borrower and admin roles on different deployments. No claim of two real extension accounts in one deployment. Issuer actions and counterpart actions use CLI keys.",
    };
  }
} catch {
  /* Missing current admin proof leaves coverage partial. */
}
let ci;
try {
  const runs = JSON.parse(
    execFileSync(
      "gh",
      [
        "run",
        "list",
        "--branch",
        "feat/permissioned-rwa-credit",
        "--limit",
        "1",
        "--json",
        "databaseId,status,conclusion,url,headSha",
      ],
      { encoding: "utf8" },
    ),
  );
  ci = runs[0] ?? { status: "no run found" };
  if (ci.databaseId) {
    const checks = JSON.parse(
      execFileSync(
        "gh",
        [
          "api",
          `repos/Ynyesto/hack-meridian-2026/actions/runs/${ci.databaseId}/jobs`,
        ],
        { encoding: "utf8" },
      ),
    );
    const annotations = [];
    for (const job of checks.jobs ?? []) {
      if (job.check_run_url)
        annotations.push(
          ...JSON.parse(
            execFileSync("gh", ["api", `${job.check_run_url}/annotations`], {
              encoding: "utf8",
            }),
          ).map((x) => x.message),
        );
    }
    ci.annotations = annotations;
  }
} catch {
  ci = { status: "could not query GitHub; do not infer success" };
}
save("deployments/verification.json", {
  verifiedAt: new Date().toISOString(),
  network: "testnet",
  localChecks: "deployments/local-checks.json",
  nativeTests: { passed: rustPassed, failed: 0 },
  uiLogicTests: { passed: uiPassed, failed: 0 },
  fullDemoRun: {
    completed: true,
    evidence: `deployments/${file}`,
    confirmedTransactions: full.actions.filter((x) => x.hash).length,
    expectedSimulationRejections: full.actions.filter(
      (x) => x.expectedRejection,
    ).length,
  },
  codeVerification: "deployments/code-verification.json",
  interactiveContracts: read("interactive.json").contracts,
  sacAuthorizationCheck: "deployments/sac-authorization-check.json",
  devServerSecurity: "deployments/dev-server-security.json",
  scenarioResults: [
    "payments-result.json",
    "freeze-result.json",
    "clawback-result.json",
    "oracle-result.json",
  ].map((file) => `deployments/${file}`),
  wasmSha256: local.wasmSha256,
  browser: {
    completed: true,
    evidence: "deployments/browser-evidence.json",
    confirmedTransactions: browser.confirmedTransactions.length,
    pageErrors: browser.browserErrors.length,
    transport:
      "Local Freighter protocol adapter; separate from real extension evidence",
    faultInjection: browser.faultInjection,
  },
  realWallet,
  ci,
  releasePolicy:
    "Debt-free exit only. Impairment and cumulative loss remain; borrowing does not resume.",
  refreshUiCheck: "deployments/ui-refresh-check.json",
  externalDeliverables: {
    video:
      "Narration and recording checklist prepared; no completed video claimed",
    deck: "Markdown narrative prepared; no exported deck claimed",
    reviewerAccess: "Owner must arrange and verify private repository access",
    customerValidation: "No interviews, partnerships, or traction claimed",
    hosting: "Not published",
  },
});
console.log("Updated curated current-build verification manifest.");
