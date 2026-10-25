import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const commands = [
  ["cargo", ["test", "--workspace", "--locked"]],
  ["pnpm", ["contracts:build"]],
  ["pnpm", ["bindings"]],
  ["pnpm", ["test:ui-logic"]],
  ["pnpm", ["test:treasury"]],
  ["pnpm", ["build"]],
  ["pnpm", ["check:secrets"]],
  ["pnpm", ["test:dev-security"]],
];
const checks = [];
let passed = true;
for (const [command, args] of commands) {
  const startedAt = new Date().toISOString();
  try {
    const output = execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    });
    const summary = output
      .split("\n")
      .filter((line) =>
        /test result:|tests |pass |fail |passed|checks|built in|HTTP [24]/i.test(
          line,
        ),
      )
      .slice(-12);
    checks.push({
      command: [command, ...args].join(" "),
      passed: true,
      startedAt,
      completedAt: new Date().toISOString(),
      summary,
    });
    console.log(`Passed: ${command} ${args.join(" ")}`);
  } catch (error) {
    passed = false;
    checks.push({
      command: [command, ...args].join(" "),
      passed: false,
      startedAt,
      completedAt: new Date().toISOString(),
      exitCode: error.status,
      diagnostics: `${error.stdout ?? ""}\n${error.stderr ?? ""}`.slice(-2000),
    });
    console.error(`Failed: ${command} ${args.join(" ")}`);
    break;
  }
}
const wasmSha256 = Object.fromEntries(
  ["rwa_credit_line", "mock_nav_oracle", "blend_treasury", "blend_fixture"].map((name) => [
    name,
    createHash("sha256")
      .update(readFileSync(`target/wasm32v1-none/release/${name}.wasm`))
      .digest("hex"),
  ]),
);
writeFileSync(
  "deployments/local-checks.json",
  JSON.stringify(
    { verifiedAt: new Date().toISOString(), passed, checks, wasmSha256 },
    null,
    2,
  ) + "\n",
);
if (!passed) process.exitCode = 1;
