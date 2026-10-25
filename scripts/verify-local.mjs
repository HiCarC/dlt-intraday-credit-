// Offline/local checks for the active Blend product. Chain and native-wallet gates are separate.
import { execFileSync } from "node:child_process";
const commands = [
  ["cargo", ["test", "--workspace", "--locked"]],
  ["pnpm", ["contracts:build"]],
  ["pnpm", ["bindings:check"]],
  ["pnpm", ["test:treasury"]],
  ["pnpm", ["build"]],
  ["pnpm", ["check:secrets"]],
];
for (const [cmd, args] of commands)
  execFileSync(cmd, args, { stdio: "inherit" });
