import { readFileSync, writeFileSync } from "node:fs";
import { verifyDeployment } from "../lib/deployment-verification.mjs";
const filename = process.argv[2];
if (!filename)
  throw new Error(
    "Usage: pnpm deployment:publish deployments/NAME-final2.json",
  );
const d = JSON.parse(readFileSync(filename, "utf8"));
await verifyDeployment(d);
// Explicit public fields only. Never copy signer material or arbitrary input fields.
const publicManifest = Object.fromEntries(
  [
    "interfaceVersion",
    "network",
    "networkPassphrase",
    "rpcUrl",
    "purpose",
    "fixture",
    "createdAt",
    "protocolVersion",
    "addresses",
    "contracts",
    "assets",
    "risk",
  ]
    .filter((k) => d[k] !== undefined)
    .map((k) => [k, d[k]]),
);
const pick = (object, names) =>
  Object.fromEntries(
    names
      .filter((name) => object?.[name] !== undefined)
      .map((name) => [name, object[name]]),
  );
publicManifest.addresses = pick(d.addresses, [
  "admin",
  "borrower",
  "supplier",
  "liquidator",
  "rwaIssuer",
  "usdIssuer",
  "outsider",
  "issuerDenied",
]);
publicManifest.contracts = pick(d.contracts, [
  "credit",
  "oracle",
  "collateral",
  "debt",
]);
publicManifest.risk = pick(d.risk, [
  "max_ltv_bps",
  "liquidation_threshold_bps",
  "liquidation_bonus_bps",
  "nav_max_age_seconds",
  "nav_max_deviation_bps",
  "initial_nav_anchor",
]);
if (d.assets)
  publicManifest.assets = Object.fromEntries(
    ["collateral", "debt"].map((kind) => [
      kind,
      pick(d.assets[kind], ["code", "issuer", "sac"]),
    ]),
  );
const dest =
  d.network === "mainnet"
    ? "frontend/public/deployment-mainnet.json"
    : "frontend/public/deployment.json";
writeFileSync(dest, JSON.stringify(publicManifest, null, 2) + "\n");
console.log(
  `Published verified public configuration to ${dest}. Rebuild the frontend before hosting.`,
);
