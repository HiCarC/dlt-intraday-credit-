import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { S, server, save } from "./network.mjs";
const fixtures = process.argv.slice(2);
if (!fixtures.length) fixtures.push("interactive");
const executables = [];
for (const fixture of fixtures) {
  if (!/^[a-z-]+$/.test(fixture)) throw Error("Invalid fixture name");
  const d = JSON.parse(readFileSync(`deployments/${fixture}.json`, "utf8"));
  const verified = await Promise.all(
    Object.entries(d.contracts).map(async ([component, address]) => {
      const instance = await server.getContractInstance(address);
      const type = instance.executable.type;
      if (component === "credit" || component === "oracle") {
        assert.equal(type, "contractExecutableWasm");
        const file =
          component === "credit" ? "rwa_credit_line" : "mock_nav_oracle";
        const local = createHash("sha256")
          .update(readFileSync(`target/wasm32v1-none/release/${file}.wasm`))
          .digest("hex");
        const deployed = instance.executable.value.toString();
        assert.equal(
          deployed,
          local,
          `${fixture}/${component}: deployed code differs from local WASM`,
        );
        return {
          fixture,
          component,
          address,
          type,
          wasmSha256: deployed,
          localBuildMatches: true,
        };
      }
      assert.equal(type, "contractExecutableStellarAsset");
      return { fixture, component, address, type };
    }),
  );
  executables.push(...verified);
  assert.equal(
    new S.Asset("MOCKRWA", d.addresses.rwaIssuer).contractId(
      S.Networks.TESTNET,
    ),
    d.contracts.collateral,
  );
  assert.equal(
    new S.Asset("MOCKUSD", d.addresses.usdIssuer).contractId(
      S.Networks.TESTNET,
    ),
    d.contracts.debt,
  );
}
save("deployments/code-verification.json", {
  verifiedAt: new Date().toISOString(),
  network: "testnet",
  fixtures,
  executables,
});
console.log(
  `Verified deployed WASM hashes and SAC identities for ${fixtures.join(", ")}.`,
);
