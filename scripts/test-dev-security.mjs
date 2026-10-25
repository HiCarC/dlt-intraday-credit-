// HEAD requests only: never fetch or print credential file contents.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { save } from "./network.mjs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = process.env.DEMO_UI_URL ?? "http://127.0.0.1:5173";
assert.ok(
  ["127.0.0.1", "localhost"].includes(new URL(base).hostname),
  "Run this test only against the local development server.",
);
const privatePath = `/@fs${root}/.demo-secrets/keys.json`;
const cases = [
  ["demo keys", privatePath, 403],
  ["demo keys as module", `${privatePath}?import`, 403],
  [
    "encoded demo directory",
    privatePath.replace(".demo-secrets", "%2edemo-secrets"),
    403,
  ],
  ["repository config", `/@fs${root}/.git/config`, 403],
  ["application", "/", 200],
  ["application source", "/src/main.tsx", 200],
  ["generated ABI", "/src/generated/credit-spec.json", 200],
  ["shared fee helper", `/@fs${root}/lib/assemble.mjs`, 200],
];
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
