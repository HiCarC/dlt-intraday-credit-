// Publish public fixture references only. The interface always re-reads chain state.
import { existsSync, readFileSync } from "node:fs";
import { validateDeployment } from "../lib/network-config.mjs";
import { save } from "./network.mjs";
export function publishResults() {
  const fixtures = ["payments", "freeze", "clawback"].flatMap((scenario) => {
    const path = `deployments/${scenario}-final2.json`;
    if (!existsSync(path)) return [];
    const deployment = JSON.parse(readFileSync(path, "utf8"));
    validateDeployment(deployment);
    if (deployment.network !== "testnet")
      throw Error("Scenario results must be testnet fixtures");
    if (deployment.interfaceVersion !== "final-2")
      throw Error("Result fixture ABI mismatch");
    return [{ scenario, deployment }];
  });
  save("frontend/public/scenarios-final2.json", {
    interfaceVersion: "final-2",
    fixtures,
  });
  return fixtures.length;
}
if (process.argv[1]?.endsWith("/publish-results.mjs"))
  console.log(`Published ${publishResults()} read-only result fixtures`);
