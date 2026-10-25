// Always use a fresh vault: impairment is permanent and a completed fixture cannot be reused.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { requireTestnet } from "../lib/network-config.mjs";
requireTestnet();
const id = Date.now();
const fixture = `clean-browser-${id}`;
const directory = `docs/evidence/browser-clean-${id}`;
const env = {
  ...process.env,
  CREDIT_BROWSER_MANIFEST: `deployments/${fixture}-final2.json`,
  CREDIT_BROWSER_EVIDENCE: directory,
};
for (const args of [
  ["scripts/demo.mjs", "setup", fixture],
  ["scripts/browser-test.mjs"],
  ["scripts/verify-browser.mjs", directory],
])
  execFileSync(process.execPath, args, { env, stdio: "inherit" });
const manifest = JSON.parse(readFileSync(`${directory}/manifest.json`, "utf8"));
writeFileSync(
  "docs/evidence/clean-product-browser.json",
  JSON.stringify(
    {
      completed: true,
      checkedAt: new Date().toISOString(),
      network: "testnet",
      manifest: `${directory}/manifest.json`,
      fixture: env.CREDIT_BROWSER_MANIFEST,
      confirmedUiTransactions: manifest.confirmedTransactions.length,
      verifiedReceipts: manifest.verifiedReceipts.length,
      browserErrors: manifest.browserErrors,
      backupVideo: `${directory}/${manifest.backupVideo}`,
      signingMode: manifest.recordingTransport,
    },
    null,
    2,
  ) + "\n",
);
