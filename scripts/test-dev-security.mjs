// HEAD requests only: never fetch or print credential file contents.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { save } from "./network.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = process.env.DEMO_UI_URL ?? "http://127.0.0.1:5174";
assert.ok(
  ["127.0.0.1", "localhost"].includes(new URL(base).hostname),
  "Run this test only against the local development server.",
);
// A missing file can legitimately fall through to Vite's SPA handler (HTTP 200).
// Use disposable non-secret files to verify deny rules against existing paths.
mkdirSync(join(root, ".operator-secrets"), { recursive: true });
const probeDir = mkdtempSync(join(root, ".operator-secrets", "dev-security-"));
writeFileSync(
  join(probeDir, "mainnet-keys.json"),
  "non-secret security test fixture",
  { mode: 0o600 },
);
writeFileSync(
  join(probeDir, "signer.key"),
  "non-secret security test fixture",
  { mode: 0o600 },
);
process.on("exit", () => rmSync(probeDir, { recursive: true, force: true }));
const privatePath = `/@fs${root}/.demo-secrets/keys.json`;
const cases = [
  ["demo keys", privatePath, 403],
  ["demo keys as module", `${privatePath}?import`, 403],
  [
    "encoded demo directory",
    privatePath.replace(".demo-secrets", "%2edemo-secrets"),
    403,
  ],
  ["private operator role keys", `/@fs${probeDir}/mainnet-keys.json`, 403],
  [
    "private operator signing material",
    `/@fs${probeDir}/signer.key`,
    403,
  ],
  [
    "repository metadata",
    existsSync(resolve(root, ".git/config"))
      ? `/@fs${root}/.git/config`
      : `/@fs${root}/.git`,
    403,
  ],
  ["application", "/", 200],
  ["application source", "/src/main.tsx", 200],
  ["generated ABI", "/src/generated/credit-spec.json", 200],
  ["shared fee helper", `/@fs${root}/lib/assemble.mjs`, 200],
];
if (existsSync(join(root, ".demo-secrets", "final2-keys.json")))
  cases.push([
    "standalone final-2 keys",
    `/@fs${root}/.demo-secrets/final2-keys.json`,
    403,
  ]);
const checks = [];
for (const [name, path, expected] of cases) {
  const response = await fetch(new URL(path, base), { method: "HEAD" });
  assert.equal(
    response.status,
    expected,
    `${name}: unexpected dev-server access`,
  );
  checks.push({ name, status: response.status });
  console.log(`${name}: HTTP ${response.status}`);
}
save("deployments/dev-server-security.json", {
  verifiedAt: new Date().toISOString(),
  method: "HEAD only; credential bodies were not fetched",
  passed: true,
  checks,
});
