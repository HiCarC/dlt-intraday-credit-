// Explicit signed operator action against a final-2 deployment.
import { readFileSync } from "node:fs";
import { configureDeployment, operatorKey } from "../lib/operator.mjs";
const [fixture = "interactive", role, kind, method, argsText = "{}"] =
  process.argv.slice(2);
if (!role || !kind || !method)
  throw Error(
    "Usage: node scripts/credit-call.mjs fixture admin|borrower|liquidator|rwaIssuer|usdIssuer credit|oracle|collateral|debt method JSON-args",
  );
const d = JSON.parse(
  readFileSync(
    fixture.endsWith(".json") ? fixture : `deployments/${fixture}-final2.json`,
    "utf8",
  ),
);
configureDeployment(d);
const { S, call, sac, save, evidence } = await import("./network.mjs");
const key = operatorKey(d, role);
const numeric = new Set([
  "amount",
  "price",
  "timestamp",
  "debt_amount",
  "min_collateral_out",
]);
const convert = (value, name) => {
  if (numeric.has(name)) return BigInt(value);
  if (name === "invoice_ref") {
    if (!/^[a-f0-9]{64}$/i.test(value))
      throw Error("invoice_ref must be 32-byte hex");
    return Buffer.from(value, "hex");
  }
  return value;
};
let result;
if (kind === "credit" || kind === "oracle") {
  const args = JSON.parse(argsText);
  for (const [name, value] of Object.entries(args))
    args[name] = convert(value, name);
  result = await call(key, d.contracts[kind], method, args, kind);
} else if (kind === "collateral" || kind === "debt") {
  const args = JSON.parse(argsText);
  if (!Array.isArray(args))
    throw Error(
      "SAC arguments must be an array: addresses, booleans, or raw integer strings",
    );
  await sac(
    key,
    d.contracts[kind],
    method,
    args.map((v) =>
      typeof v === "boolean"
        ? S.nativeToScVal(v)
        : /^[GC][A-Z2-7]{55}$/.test(v)
          ? S.nativeToScVal(v, { type: "address" })
          : S.nativeToScVal(BigInt(v), { type: "i128" }),
    ),
  );
} else throw Error("Unknown contract kind");
save(`docs/evidence/operator-${Date.now()}/manifest.json`, {
  completed: true,
  interfaceVersion: "final-2",
  network: d.network,
  fixture,
  role,
  kind,
  method,
  result,
  actions: evidence,
});
console.log(
  JSON.stringify(
    result ?? null,
    (_, v) => (typeof v === "bigint" ? String(v) : v),
    2,
  ),
);
