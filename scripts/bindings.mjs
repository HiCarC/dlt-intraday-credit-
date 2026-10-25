import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { contract } from "@stellar/stellar-sdk";
const output = "frontend/src/generated";
mkdirSync(output, { recursive: true });
for (const [kind, file] of [
  ["credit", "rwa_credit_line"],
  ["oracle", "mock_nav_oracle"],
]) {
  const spec = contract.Spec.fromWasm(
    readFileSync(`target/wasm32v1-none/release/${file}.wasm`),
  );
  writeFileSync(
    `${output}/${kind}-spec.json`,
    JSON.stringify(
      spec.entries.map((x) => x.toXDR("base64")),
      null,
      2,
    ) + "\n",
  );
}
console.log("Generated frontend contract specifications from compiled WASM");
