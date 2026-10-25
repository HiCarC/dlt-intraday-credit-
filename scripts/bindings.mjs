import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { contract } from "@stellar/stellar-sdk";
const output = "frontend/src/generated";
mkdirSync(output, { recursive: true });
const check = process.argv.includes("--check");
const standalone = process.argv.includes("--standalone");
for (const [kind, file] of [
  ["credit", "rwa_credit_line"],
  ["oracle", "mock_nav_oracle"],
  ["treasury", "blend_treasury"],
  ["blendFixture", "blend_fixture"],
  ["blendPool", "pool"],
].filter(([kind]) => !standalone || ["credit", "oracle"].includes(kind))) {
  const spec = contract.Spec.fromWasm(
    readFileSync(
      kind === "blendPool"
        ? "vendor/blend/pool.wasm"
        : `target/wasm32v1-none/release/${file}.wasm`,
    ),
  );
  const text =
    JSON.stringify(
      spec.entries.map((x) => x.toXDR("base64")),
      null,
      2,
    ) + "\n";
  const path = `${output}/${kind}-spec.json`;
  if (check) {
    if (readFileSync(path, "utf8") !== text)
      throw new Error(`${kind} bindings differ from compiled WASM`);
  } else writeFileSync(path, text);
}
console.log(
  check
    ? "Bindings match compiled WASM"
    : "Generated frontend contract specifications from compiled WASM",
);
