// External, team-funded, intentionally early Blend auction fill; not market demand.
import { readFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  S,
  server,
  deploy,
  call,
  view,
  sac,
  save,
  evidence,
} from "./network.mjs";
const m = JSON.parse(
    readFileSync(
      process.env.TREASURY_MANIFEST ?? "deployments/blend-product-testnet.json",
    ),
  ),
  secrets = JSON.parse(readFileSync(".demo-secrets/blend-product-keys.json"));
const keys = Object.fromEntries(
  Object.entries(secrets).map(([k, v]) => [k, S.Keypair.fromSecret(v)]),
);
const U = 10000000n,
  a = (x) => S.nativeToScVal(x, { type: "address" });
let controller,
  passed = false,
  results = {};
const prices = async (value) => {
  const ids = [m.contracts.collateral, m.contracts.usd, m.contracts.usdt].sort(
    (x, y) => Buffer.compare(a(x).toXDR(), a(y).toXDR()),
  );
  await call(
    keys.oraclePublisher,
    m.contracts.services,
    "set_prices",
    {
      prices: new Map(
        ids.map((id) => [id, id === m.contracts.collateral ? value : U]),
      ),
      timestamp: BigInt((await server.getLatestLedger()).closeTime),
    },
    "blendFixture",
  );
};
try {
  controller = await deploy(keys.admin, "treasury", {
    business: m.business,
    approver: m.approver,
    pool: m.contracts.pool,
    pool_hash: Buffer.from(m.wasm.pool, "hex"),
    collateral: m.contracts.collateral,
    debts: [m.contracts.usd, m.contracts.usdt],
    oracle: m.contracts.services,
    guardian: m.guardian,
  });
  await sac(keys.agent, m.contracts.collateral, "set_authorized", [
    a(controller),
    S.nativeToScVal(true, { type: "bool" }),
  ]);
  await call(
    keys.admin,
    controller,
    "approve_route",
    {
      expires_at: BigInt(Math.floor(Date.now() / 1000) + 86400),
      evidence_hash: S.hash(Buffer.from("testnet auction route")),
    },
    "treasury",
  );
  await prices(U);
  await call(
    keys.borrower,
    controller,
    "supply",
    { amount: 1000n * U },
    "treasury",
  );
  const payment = {
    business: m.business,
    controller,
    pool: m.contracts.pool,
    network: S.hash(Buffer.from(m.networkPassphrase)),
    recipient: m.supplier,
    asset: m.contracts.usd,
    amount: 600n * U,
    invoice: randomBytes(32),
    version: 1,
    expires: BigInt((await server.getLatestLedger()).closeTime) + 600n,
    nonce: randomBytes(32),
  };
  await call(
    keys.admin,
    controller,
    "approve_payment",
    { payment },
    "treasury",
  );
  await call(keys.borrower, controller, "pay", { payment }, "treasury");
  await call(
    keys.admin,
    controller,
    "set_paused",
    { paused: true },
    "treasury",
  );
  await prices(8000000n);
  const before = await view(
    keys.admin,
    controller,
    "positions",
    {},
    "treasury",
  );
  const auction = await call(
    keys.supplier,
    m.contracts.pool,
    "new_auction",
    {
      auction_type: 0,
      user: controller,
      bid: [m.contracts.usd],
      lot: [m.contracts.collateral],
      percent: 50,
    },
    "blendPool",
  );
  await sac(keys.usdIssuer, m.contracts.usd, "mint", [
    a(keys.liquidator.publicKey()),
    S.nativeToScVal(1000n * U, { type: "i128" }),
  ]);
  await sac(keys.agent, m.contracts.collateral, "set_authorized", [
    a(keys.liquidator.publicKey()),
    S.nativeToScVal(false, { type: "bool" }),
  ]);
  await call(
    keys.liquidator,
    m.contracts.pool,
    "submit",
    {
      from: keys.liquidator.publicKey(),
      spender: keys.liquidator.publicKey(),
      to: keys.liquidator.publicKey(),
      requests: [
        { request_type: 6, address: controller, amount: 100n },
        { request_type: 5, address: m.contracts.usd, amount: 1000n * U },
      ],
    },
    "blendPool",
  );
  const after = await view(keys.admin, controller, "positions", {}, "treasury");
  assert.notDeepEqual(before, after);
  assert((await view(keys.admin, controller, "config", {}, "treasury")).paused);
  const liq = await view(
    keys.admin,
    m.contracts.pool,
    "get_positions",
    { address: keys.liquidator.publicKey() },
    "blendPool",
  );
  assert(liq.collateral.length > 0);
  let rejected = false;
  try {
    await call(
      keys.liquidator,
      m.contracts.pool,
      "submit",
      {
        from: keys.liquidator.publicKey(),
        spender: keys.liquidator.publicKey(),
        to: keys.liquidator.publicKey(),
        requests: [
          {
            request_type: 3,
            address: m.contracts.collateral,
            amount: 1000n * U,
          },
        ],
      },
      "blendPool",
    );
  } catch (error) {
    if (!String(error).includes("Error(Contract")) throw error;
    rejected = true;
    evidence.push({
      label: "issuer-revoked liquidator cannot withdraw underlying",
      stage: "simulation",
      expectedRejection: true,
      at: new Date().toISOString(),
    });
  }
  assert(rejected);
  await sac(keys.agent, m.contracts.collateral, "set_authorized", [
    a(keys.liquidator.publicKey()),
    S.nativeToScVal(true, { type: "bool" }),
  ]);
  await call(
    keys.liquidator,
    m.contracts.pool,
    "submit",
    {
      from: keys.liquidator.publicKey(),
      spender: keys.liquidator.publicKey(),
      to: keys.liquidator.publicKey(),
      requests: [
        { request_type: 3, address: m.contracts.collateral, amount: 1000n * U },
      ],
    },
    "blendPool",
  );
  await prices(U);
  await call(
    keys.borrower,
    controller,
    "repay",
    { asset: m.contracts.usd, max_amount: 700n * U, close: true },
    "treasury",
  );
  await call(
    keys.borrower,
    controller,
    "withdraw",
    { amount: 1000n * U },
    "treasury",
  );
  assert.equal(
    await view(
      keys.admin,
      controller,
      "debt",
      { asset: m.contracts.usd },
      "treasury",
    ),
    0n,
  );
  results = {
    before,
    auction,
    after,
    liquidatorAcquiredPositionsWhileIssuerRevoked: true,
    unauthorizedUnderlyingWithdrawalRejected: true,
    restoredAuthorizationAllowedWithdrawal: true,
    appPausedDuringExternalFill: true,
  };
  passed = true;
} finally {
  // A failed demonstration must not leave the shared fixture price artificially depressed.
  await prices(U).catch(() => {});
  save("evidence/treasury-auction.json", {
    at: new Date().toISOString(),
    passed,
    controller,
    pool: m.contracts.pool,
    scope:
      "Real Blend V2 pool on testnet; synthetic assets/prices/backstop; team-funded early auction fill. No commercial liquidation demand proven.",
    wasm: m.wasm.controller,
    results,
    receipts: evidence,
  });
}
