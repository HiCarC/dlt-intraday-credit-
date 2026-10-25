// Current final-2 evidence only; historical recovery/old-ABI records are not promoted.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { save } from "./network.mjs";
const sha = (name) =>
  createHash("sha256")
    .update(readFileSync(`target/wasm32v1-none/release/${name}.wasm`))
    .digest("hex");
const hashes = {
  rwa_credit_line: sha("rwa_credit_line"),
  mock_nav_oracle: sha("mock_nav_oracle"),
};
const runs = [];
for (const name of readdirSync("docs/evidence")) {
  const path = `docs/evidence/${name}/manifest.json`;
  if (!existsSync(path)) continue;
  const run = JSON.parse(readFileSync(path, "utf8"));
  if (
    run.interfaceVersion === "final-2" &&
    run.completed &&
    run.mode === "all" &&
    JSON.stringify(run.wasmSha256) === JSON.stringify(hashes)
  )
    runs.push(path);
}
const walletPath = "docs/evidence/final2-freighter.json";
const wallet = existsSync(walletPath)
  ? JSON.parse(readFileSync(walletPath, "utf8"))
  : null;
const evidenceDirs = readdirSync("docs/evidence")
  .filter((name) => existsSync(`docs/evidence/${name}/manifest.json`))
  .sort();
const latestCompleted = (prefix, predicate = () => true) =>
  evidenceDirs
    .filter((name) => name.startsWith(prefix))
    .reverse()
    .map((name) => ({
      path: `docs/evidence/${name}/manifest.json`,
      data: JSON.parse(
        readFileSync(`docs/evidence/${name}/manifest.json`, "utf8"),
      ),
    }))
    .find((x) => x.data.completed && predicate(x.data));
const browser = latestCompleted(
  "browser-",
  (x) =>
    x.wasmSha256?.rwa_credit_line === hashes.rwa_credit_line &&
    x.onchainVerifiedAt,
);
const maintenance = latestCompleted("maintenance-");
const setup = latestCompleted("setup-idempotence-");
const local = JSON.parse(
  readFileSync("docs/evidence/final2-local-checks.json", "utf8"),
);
const manifest = {
  interfaceVersion: "final-2",
  verifiedAt: new Date().toISOString(),
  wasmSha256: hashes,
  twicePassingScenarios: runs.length >= 2,
  currentBuildRuns: runs,
  independentReview: "docs/findings/contract-review.md",
  findings: "docs/findings/wp0.md",
  localChecks: {
    evidence: "docs/evidence/final2-local-checks.json",
    passed: local.passed,
  },
  browser: browser
    ? {
        completed: true,
        evidence: browser.path,
        confirmedUiTransactions: browser.data.confirmedTransactions.length,
        verifiedReceipts: browser.data.verifiedReceipts.length,
        pageErrors: browser.data.browserErrors.length,
      }
    : { completed: false },
  backupVideo: browser
    ? `${browser.path.replace("manifest.json", "")}${browser.data.backupVideo}`
    : null,
  maintenance: maintenance?.path ?? null,
  setupIdempotence: setup?.path ?? null,
  realWallet:
    wallet?.completed && wallet.creditWasmSha256 === hashes.rwa_credit_line
      ? {
          completed: true,
          evidence: walletPath,
          wallet: wallet.wallet,
          receipts: wallet.receipts,
        }
      : {
          completed: false,
          reason:
            "Current-build installed Freighter signing has not been verified",
        },
  releasePolicy: "Permanent impairment; no recovery/release/reset API",
  historicalEvidence: "docs/archive/deployments/verification.json (old ABI)",
  pendingDelivery: [
    "Reviewer access/publication are separate",
  ],
};
save("docs/evidence/final2-verification.json", manifest);
console.log(JSON.stringify(manifest, null, 2));
