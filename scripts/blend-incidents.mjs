// Real testnet issuer/guardian scenarios; keys stay in this local process.
import { readFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { S, call, sac, view, evidence, save } from "./network.mjs";
import { Store } from "../hosting/lib/store.mjs";
import { maintenance } from "../hosting/lib/maintenance.mjs";
import { snapshot, plain } from "../hosting/lib/chain.mjs";
import { localD1 } from "../backend/d1-local.mjs";
const m = JSON.parse(readFileSync("deployments/blend-incidents-testnet.json"));
const seeds = JSON.parse(readFileSync(".demo-secrets/blend-product-keys.json"));
const k = Object.fromEntries(
  Object.entries(seeds).map(([r, s]) => [r, S.Keypair.fromSecret(s)]),
);
mkdirSync(".treasury-data", { recursive: true, mode: 0o700 });
const db = localD1(`.treasury-data/incidents-${m.contracts.controller}.sqlite`),
  store = new Store(db, `${m.network}:${m.business}:${m.contracts.controller}`);
const env = { DEMO_GUARDIAN_SEED: seeds.guardian }; // no price signer needed for incident predicates
const U = 10000000n,
  a = (x) => S.nativeToScVal(x, { type: "address" }),
  p = (x) => S.nativeToScVal(x, { type: "i128" });
const checks = [];
async function reject(label, fn) {
  let failed = false;
  try {
    await fn();
  } catch {
    failed = true;
  }
  assert(failed, label);
  checks.push(label);
}
async function tickUntilSuspended() {
  for (let i = 0; i < 20; i++) {
    const r = await maintenance(env, m, store);
    if (r.status === "unavailable") throw Error(r.error);
    const status = await view(
      k.admin,
      m.contracts.controller,
      "admission_status",
      {},
      "treasury",
    );
    if (!status.active) return;
    await delay(1200);
  }
  throw Error("Guardian suspension not confirmed");
}
let before = (await store.get("monitor", "latest"))?.snapshot;
if (!process.env.BLEND_INCIDENT_RESUME) {
  await call(
    k.borrower,
    m.contracts.controller,
    "supply",
    { amount: 1000n * U },
    "treasury",
  );
  const payment = {
    business: m.business,
    controller: m.contracts.controller,
    pool: m.contracts.pool,
    network: S.hash(Buffer.from(m.networkPassphrase)),
    recipient: m.supplier,
    asset: m.contracts.usd,
    amount: 100n * U,
    invoice: S.hash(Buffer.from("incident-payment-" + m.contracts.controller)),
    version: 1,
    expires: BigInt(Math.floor(Date.now() / 1000) + 1800),
    nonce: S.hash(Buffer.from("incident-nonce-" + m.contracts.controller)),
  };
  await call(
    k.admin,
    m.contracts.controller,
    "approve_payment",
    { payment },
    "treasury",
  );
  await call(
    k.borrower,
    m.contracts.controller,
    "pay",
    { payment },
    "treasury",
  );
  await maintenance(env, m, store);
  await reject("Non-agent cannot freeze the pool", () =>
    sac(k.borrower, m.contracts.collateral, "set_authorized", [
      a(m.contracts.pool),
      S.nativeToScVal(false),
    ]),
  );
  await sac(k.agent, m.contracts.collateral, "set_authorized", [
    a(m.business),
    S.nativeToScVal(false),
  ]);
  await maintenance(env, m, store);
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
  checks.push(
    "Borrower freeze does not freeze pool custody or suspend its route",
  );
  await sac(k.agent, m.contracts.collateral, "set_authorized", [
    a(m.business),
    S.nativeToScVal(true),
  ]);
  before = await snapshot(m);
  await sac(k.agent, m.contracts.collateral, "set_authorized", [
    a(m.contracts.pool),
    S.nativeToScVal(false),
  ]);
  await reject("Frozen pool rejects direct supply", () =>
    call(
      k.borrower,
      m.contracts.controller,
      "supply",
      { amount: U },
      "treasury",
    ),
  );
}
await tickUntilSuspended();
checks.push("Confirmed pool freeze triggers limited guardian suspension");
await reject("Guardian cannot activate route", () =>
  call(
    k.guardian,
    m.contracts.controller,
    "approve_route",
    {
      expires_at: BigInt(Math.floor(Date.now() / 1000) + 86400),
      evidence_hash: S.hash(Buffer.from("forbidden")),
    },
    "treasury",
  ),
);
await call(
  k.borrower,
  m.contracts.controller,
  "repay",
  { asset: m.contracts.usd, max_amount: 10n * U, close: false },
  "treasury",
);
checks.push(
  "Repayment remains available while pool custody is frozen and route suspended",
);
await sac(k.agent, m.contracts.collateral, "set_authorized", [
  a(m.contracts.pool),
  S.nativeToScVal(true),
]);
for (const i of await store.all("incident"))
  await store.put("incident", i.id, {
    ...i,
    status: "RESOLVED",
    resolutionNote: "Synthetic permission restoration, no debt forgiveness",
  });
assert(
  !(
    await view(
      k.admin,
      m.contracts.controller,
      "admission_status",
      {},
      "treasury",
    )
  ).active,
);
checks.push("Incident resolution does not reactivate route");
await call(
  k.admin,
  m.contracts.controller,
  "approve_route",
  {
    expires_at: BigInt(Math.floor(Date.now() / 1000) + 86400),
    evidence_hash: S.hash(Buffer.from("testnet-restore")),
  },
  "treasury",
);
const beforeBurn = await snapshot(m);
await sac(k.agent, m.contracts.collateral, "clawback", [
  a(m.contracts.pool),
  p(100n * U),
]);
await tickUntilSuspended();
const afterBurn = await snapshot(m);
assert.deepEqual(
  afterBurn.positions.liabilities,
  beforeBurn.positions.liabilities,
);
assert.equal(
  BigInt(afterBurn.poolCollateralBalance),
  BigInt(beforeBurn.poolCollateralBalance) - 100n * U,
);
checks.push(
  "Agent clawback burns pool-held collateral without reallocating or forgiving Blend liabilities",
);
const incidents = await store.all("incident");
assert(incidents.some((i) => i.kind === "CLAWBACK" && i.hash));
assert(incidents.every((i) => i.lossAttribution === "UNDETERMINED"));
checks.push(
  "Confirmed issuer transactions and snapshots retained without invented borrower loss allocation",
);
// Restore test-only pool backing; this is not a production workout mechanism.
await sac(k.agent, m.contracts.collateral, "mint", [
  a(m.contracts.pool),
  p(100n * U),
]);
for (const i of await store.all("incident"))
  await store.put("incident", i.id, {
    ...i,
    status: "RESOLVED",
    resolutionNote: "Test-only mock tokens restored to pool",
  });
await call(
  k.admin,
  m.contracts.controller,
  "approve_route",
  {
    expires_at: BigInt(Math.floor(Date.now() / 1000) + 86400),
    evidence_hash: S.hash(Buffer.from("testnet-final-restore")),
  },
  "treasury",
);
await call(
  k.borrower,
  m.contracts.controller,
  "repay",
  { asset: m.contracts.usd, max_amount: 200n * U, close: true },
  "treasury",
);
await call(
  k.borrower,
  m.contracts.controller,
  "withdraw",
  { amount: 1000n * U },
  "treasury",
);
save("evidence/blend-product-incidents.json", {
  passed: true,
  at: new Date().toISOString(),
  scope:
    "CLI/keeper signers, actual Stellar testnet, synthetic assets and dependencies; no native extension claim",
  contracts: m.contracts,
  checks,
  before,
  beforeBurn,
  afterBurn,
  incidents,
  guardianReceipts: await store.all("serviceReceipt"),
  receipts: evidence,
});
console.log(`Passed ${checks.length} agent/guardian incident checks`);
