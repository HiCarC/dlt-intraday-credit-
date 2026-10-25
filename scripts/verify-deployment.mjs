import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { S, server, save } from "./network.mjs";
const d = JSON.parse(readFileSync("deployments/interactive.json", "utf8"));
const executables = [];
for (const [component, address] of Object.entries(d.contracts)) {
  const instance = await server.getContractInstance(address);
  const type = instance.executable.type;
  if (component === "credit" || component === "oracle") {
    assert.equal(type, "contractExecutableWasm");
    const file = component === "credit" ? "rwa_credit_line" : "mock_nav_oracle";
    const local = createHash("sha256")
      .update(readFileSync(`target/wasm32v1-none/release/${file}.wasm`))
      .digest("hex");
    const deployed = instance.executable.value.toString();
    assert.equal(
      deployed,
      local,
      `${component}: deployed code differs from local WASM`,
    );
    executables.push({
      component,
      address,
      type,
      wasmSha256: deployed,
      localBuildMatches: true,
    });
  } else {
    assert.equal(type, "contractExecutableStellarAsset");
    executables.push({ component, address, type });
  }
}
assert.equal(
  new S.Asset("MOCKRWA", d.addresses.rwaIssuer).contractId(S.Networks.TESTNET),
  d.contracts.collateral,
);
assert.equal(
  new S.Asset("MOCKUSD", d.addresses.usdIssuer).contractId(S.Networks.TESTNET),
  d.contracts.debt,
);
save("deployments/code-verification.json", {
  verifiedAt: new Date().toISOString(),
  network: "testnet",
  executables,
});
console.log("Verified deployed WASM hashes and both SAC asset identities.");
