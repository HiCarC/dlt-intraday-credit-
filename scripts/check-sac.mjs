import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { S, server, networkPassphrase, save } from "./network.mjs";
const d = JSON.parse(
  readFileSync(`deployments/${process.argv[2] ?? "payments"}.json`, "utf8"),
);
const addr = (x) => S.nativeToScVal(x, { type: "address" });
const tx = new S.TransactionBuilder(
  await server.getAccount(d.addresses.borrower),
  { fee: "100", networkPassphrase },
)
  .addOperation(
    new S.Contract(d.contracts.collateral).call(
      "transfer",
      addr(d.addresses.borrower),
      addr(d.addresses.outsider),
      S.nativeToScVal(1n, { type: "i128" }),
    ),
  )
  .setTimeout(60)
  .build();
const result = await server.simulateTransaction(tx);
assert.ok(S.rpc.Api.isSimulationError(result));
assert.match(result.error, /balance is deauthorized/);
save("deployments/sac-authorization-check.json", {
  stage: "simulation",
  network: "testnet",
  at: new Date().toISOString(),
  collateral: d.contracts.collateral,
  from: d.addresses.borrower,
  to: d.addresses.outsider,
  result: "SAC rejected an unauthorized recipient",
  diagnostics: result.error,
});
console.log(
  "Built-in testnet SAC rejected the direct transfer: balance is deauthorized.",
);
