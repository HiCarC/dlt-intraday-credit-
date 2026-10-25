import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { verifyDeployment } from "../lib/deployment-verification.mjs";
const filename = process.argv[2] ?? "deployments/interactive-final2.json";
const result = await verifyDeployment(
  JSON.parse(readFileSync(filename, "utf8")),
);
mkdirSync("docs/evidence", { recursive: true });
writeFileSync(
  `docs/evidence/deployment-${result.network}-verification.json`,
  JSON.stringify(result, null, 2) + "\n",
);
console.log(
  `Verified ${result.network} deployment code, assets and configuration.`,
);
