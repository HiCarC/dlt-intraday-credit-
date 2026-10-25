// Supplemental real testnet evidence; does not touch pool authorization or balances.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { S, sac, view, save, evidence } from "./network.mjs";
import { Store } from "../hosting/lib/store.mjs";
import { localD1 } from "../backend/d1-local.mjs";
import { maintenance } from "../hosting/lib/maintenance.mjs";
const m = JSON.parse(readFileSync("deployments/blend-incidents-testnet.json"));
const seeds = JSON.parse(readFileSync(".demo-secrets/blend-product-keys.json"));
const k = Object.fromEntries(
  Object.entries(seeds).map(([r, s]) => [r, S.Keypair.fromSecret(s)]),
);
const store = new Store(
  localD1(`.treasury-data/incidents-${m.contracts.controller}.sqlite`),
  `${m.network}:${m.business}:${m.contracts.controller}`,
);
const a = (x) => S.nativeToScVal(x, { type: "address" });
assert(
  (
    await view(
      k.admin,
      m.contracts.controller,
      "admission_status",
      {},
      "treasury",
    )
  ).active,
);
let rejection;
try {
  await sac(k.borrower, m.contracts.collateral, "set_authorized", [
    a(m.contracts.pool),
    S.nativeToScVal(false),
  ]);
} catch (e) {
  rejection = String(e.message);
}
assert(
  rejection && /auth|contract|invalidaction/i.test(rejection),
  "Must reject by contract authorization, not a transport failure",
);
try {
  await sac(k.agent, m.contracts.collateral, "set_authorized", [
    a(m.business),
    S.nativeToScVal(false),
  ]);
  const result = await maintenance(
    { DEMO_GUARDIAN_SEED: seeds.guardian },
    m,
    store,
  );
  assert.equal(result.status, "ok", result.error);
  assert(
    (
      await view(
        k.admin,
        m.contracts.controller,
        "admission_status",
        {},
        "treasury",
      )
    ).active,
  );
  save("evidence/blend-agent-check.json", {
    passed: true,
    at: new Date().toISOString(),
    scope:
      "Actual testnet CLI/keeper verification; synthetic tokens, no native wallet claim",
    controller: m.contracts.controller,
    checks: [
      "Non-agent freeze rejected by native authorization",
      "Borrower receipt freeze does not freeze pool custody or suspend route",
    ],
    rejection,
    maintenance: result,
    receipts: evidence,
  });
} finally {
  await sac(k.agent, m.contracts.collateral, "set_authorized", [
    a(m.business),
    S.nativeToScVal(true),
  ]);
}
