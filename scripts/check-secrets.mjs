import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter(Boolean);
const failed = [];
for (const file of new Set(files)) {
  if (!existsSync(file) || /\.(png|jpg|woff2?|wasm|webm)$/.test(file)) continue;
  const body = readFileSync(file, "utf8");
  if (
    /\bS[A-Z2-7]{55}\b/.test(body) ||
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(body)
  )
    failed.push(file);
}
if (failed.length) {
  console.error("Possible private key material in:", failed.join(", "));
  process.exitCode = 1;
} else
  console.log(
    `Secret-pattern check passed for ${new Set(files).size} nonignored files.`,
  );
