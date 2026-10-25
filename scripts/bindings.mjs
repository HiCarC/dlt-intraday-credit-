import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { contract } from "@stellar/stellar-sdk";
const output = "frontend/src/generated";
mkdirSync(output, { recursive: true });
const check = process.argv.includes("--check");
for (const [kind, file] of [
  ["treasury", "blend_treasury"],
  ["blendFixture", "blend_fixture"],
  ["blendPool", "pool"],
]) {
  const spec = contract.Spec.fromWasm(
    readFileSync(kind === "blendPool" ? "vendor/blend/pool.wasm" : `target/wasm32v1-none/release/${file}.wasm`),
  );
  const entries = spec.entries.map((x) => x.toXDR("base64"));
  const path = `${output}/${kind}-spec.json`;
  if (check) {
    // Entry order depends on the Rust toolchain; Spec lookups are by name, so compare as sets.
    const committed = JSON.parse(readFileSync(path, "utf8"));
    if (JSON.stringify(committed.sort()) !== JSON.stringify(entries.sort()))
      throw new Error(`${kind} bindings differ from compiled WASM`);
  } else writeFileSync(path, JSON.stringify(entries, null, 2) + "\n");
}
console.log(
  check
    ? "Bindings match compiled WASM"
    : "Generated frontend contract specifications from compiled WASM",
);
