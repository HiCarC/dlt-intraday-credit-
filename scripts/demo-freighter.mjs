// Recorded-demo fixture: business, approver and supplier are Freighter accounts.
// Only public addresses are used; no extension key is read. Testnet only.
import { readFileSync, existsSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { redstonePrices } from "../hosting/lib/redstone.mjs";
import { derivePosition } from "../lib/blend-view.mjs";
import {
  withPriceRecovery,
  restorePriceRecovery,
} from "../lib/demo-price-recovery.mjs";
import {
  S,
  server,
  networkPassphrase,
  call,
  view,
  deploy,
  sac,
  tokenBalance,
  save,
  evidence,
} from "./network.mjs";
const mode = process.argv[2] ?? "status";
const BASE = "deployments/blend-product-testnet.json",
  PATH = "deployments/demo-testnet.json";
if (networkPassphrase !== S.Networks.TESTNET) throw Error("Testnet only");
const keys = Object.fromEntries(
  Object.entries(
    JSON.parse(readFileSync(".demo-secrets/blend-product-keys.json", "utf8")),
  ).map(([r, s]) => [r, S.Keypair.fromSecret(s)]),
);
const U = 10_000_000n,
  R = 1_000_000_000_000n;
const a = (x) => S.nativeToScVal(x, { type: "address" });
const n = (x) => S.nativeToScVal(x, { type: "i128" });
const units = (x) => (Number(x) / 1e7).toFixed(2);
// Soroban maps decode as Map, pair arrays or objects depending on the key type.
const get = (map, k) =>
  (map instanceof Map
    ? map.get(k)
    : Array.isArray(map)
      ? map.find(([x]) => x === k)?.[1]
      : map?.[k]) ?? 0n;
const horizon = async (id) => {
  const r = await fetch(`https://horizon-testnet.stellar.org/accounts/${id}`);
  return r.ok ? r.json() : null;
};
const trusts = (state, asset) =>
  !!state?.balances.some(
    (b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer,
  );
let m = existsSync(PATH) ? JSON.parse(readFileSync(PATH, "utf8")) : null;
const recoveryPath = () =>
  `.treasury-data/demo-price-recovery-${m.contracts.services}.json`;
function publish() {
  save(PATH, m);
  // The UI and local API serve this manifest while recording the demo.
  save("frontend/public/deployment.json", m);
}

async function setup() {
  const base = JSON.parse(readFileSync(BASE, "utf8"));
  const roles = {
    business: process.env.DEMO_BUSINESS,
    approver: process.env.DEMO_APPROVER,
    supplier: process.env.DEMO_SUPPLIER,
  };
  for (const [role, id] of Object.entries(roles))
    if (!S.StrKey.isValidEd25519PublicKey(id ?? ""))
      throw Error(`Set DEMO_${role.toUpperCase()} to a Freighter G... address`);
  if (new Set(Object.values(roles)).size !== 3)
    throw Error("Business, approver and supplier must be distinct accounts");
  for (const id of Object.values(roles))
    if (!(await horizon(id))) {
      const r = await fetch(`https://friendbot.stellar.org/?addr=${id}`);
      if (!r.ok) throw Error(`Friendbot funding failed for ${id}`);
    }
  const controller = await deploy(keys.admin, "treasury", {
    business: roles.business,
    approver: roles.approver,
    pool: base.contracts.pool,
    pool_hash: Buffer.from(base.wasm.pool, "hex"),
    collateral: base.contracts.collateral,
    debts: [base.contracts.usd, base.contracts.usdt],
    oracle: base.contracts.services,
    guardian: base.guardian,
  });
  await sac(keys.agent, base.contracts.collateral, "set_authorized", [
    a(controller),
    S.nativeToScVal(true, { type: "bool" }),
  ]);
  m = {
    ...base,
    ...roles,
    createdAt: new Date().toISOString(),
    contracts: { ...base.contracts, controller },
    wasm: {
      ...base.wasm,
      controller: createHash("sha256")
        .update(
          readFileSync("target/wasm32v1-none/release/blend_treasury.wasm"),
        )
        .digest("hex"),
    },
    monitorStartLedger: (await server.getLatestLedger()).sequence,
    fixture: "freighter-demo",
  };
  publish();
  console.log(
    "Controller deployed. Next: add trustlines in the UI as business and supplier, then run demo:fund.",
  );
}

async function refresh() {
  const quotes = await redstonePrices(m);
  await call(
    keys.oraclePublisher,
    m.contracts.services,
    "set_prices",
    { prices: quotes.prices, timestamp: quotes.timestamp },
    "blendFixture",
  );
  rmSync(recoveryPath(), { force: true });
}

async function fund() {
  const [business, supplier] = await Promise.all([
    horizon(m.business),
    horizon(m.supplier),
  ]);
  const missing = [
    ...["collateral", "usd", "usdt"]
      .filter((k) => !trusts(business, m.assets[k]))
      .map((k) => `business ${m.assets[k].code}`),
    ...["usd", "usdt"]
      .filter((k) => !trusts(supplier, m.assets[k]))
      .map((k) => `supplier ${m.assets[k].code}`),
  ];
  if (missing.length)
    throw Error(
      `Missing trustlines (${missing.join(", ")}). Use "Add synthetic test asset trustlines" in the UI with each wallet.`,
    );
  await sac(keys.agent, m.contracts.collateral, "set_authorized", [
    a(m.business),
    S.nativeToScVal(true, { type: "bool" }),
  ]);
  // Top up to fixed targets so reruns do not keep minting.
  for (const [k, issuer, target] of [
    ["collateral", "agent", BigInt(process.env.DEMO_COLLATERAL ?? 1000) * U],
    ["usd", "usdIssuer", 50n * U],
    ["usdt", "usdIssuer", 50n * U],
  ]) {
    const have = await tokenBalance(keys.admin, m.contracts[k], m.business);
    if (have < target)
      await sac(keys[issuer], m.contracts[k], "mint", [
        a(m.business),
        n(target - have),
      ]);
  }
  await refresh();
  console.log(
    `Business holds ${units(await tokenBalance(keys.admin, m.contracts.collateral, m.business))} SIMRWA.`,
  );
}

async function position() {
  const ledger = await server.getLatestLedger();
  const rows = await Promise.all(
    ["collateral", "usd", "usdt"].map(async (key) => {
      const id = m.contracts[key];
      const [reserve, price] = await Promise.all([
        view(keys.admin, m.contracts.pool, "get_reserve", { asset: id }, "blendPool"),
        view(
          keys.admin,
          m.contracts.services,
          "lastprice",
          { asset: { tag: "Stellar", values: [id] } },
          "blendFixture",
        ),
      ]);
      return { key, id, reserve, price, cash: 0n };
    }),
  );
  const positions = await view(
    keys.admin,
    m.contracts.controller,
    "positions",
    {},
    "treasury",
  );
  return {
    rows,
    positions,
    view: derivePosition(rows, positions, Number(ledger.closeTime), 0, false),
  };
}
const hf = (v) =>
  v.health === null ? "no debt" : (Number(v.health) / 1e7).toFixed(3);
function describe({ rows, positions, view: v }) {
  const amount = (side, row) => {
    const raw = get(side, row.reserve.config.index),
      rate = side === positions.collateral ? row.reserve.data.b_rate : row.reserve.data.d_rate;
    return (raw * rate) / R;
  };
  return {
    health: hf(v),
    liquidatable: v.liquidatable,
    collateral: units(amount(positions.collateral, rows[0])),
    debt: Object.fromEntries(
      rows.slice(1).map((r) => [m.assets[r.key].code, units(amount(positions.liabilities, r))]),
    ),
  };
}

function priceSnapshot(rows) {
  return {
    networkPassphrase: m.networkPassphrase,
    oracle: m.contracts.services,
    timestamp: String(
      rows.reduce(
        (oldest, r) =>
          r.price.timestamp < oldest ? r.price.timestamp : oldest,
        rows[0].price.timestamp,
      ),
    ),
    prices: rows
      .map((r) => [r.id, String(r.price.price)])
      .sort(([x], [y]) => Buffer.compare(a(x).toXDR(), a(y).toXDR())),
  };
}

async function publishSnapshot(snapshot) {
  if (
    snapshot.networkPassphrase !== m.networkPassphrase ||
    snapshot.oracle !== m.contracts.services
  )
    throw Error("Saved prices belong to another network or oracle");
  await call(
    keys.oraclePublisher,
    m.contracts.services,
    "set_prices",
    {
      prices: new Map(
        snapshot.prices.map(([id, price]) => [id, BigInt(price)]),
      ),
      timestamp: BigInt(snapshot.timestamp),
    },
    "blendFixture",
  );
}

async function setPrices(rows, collateralPrice) {
  const snapshot = priceSnapshot(rows);
  snapshot.prices = snapshot.prices.map(([id, price]) => [
    id,
    id === m.contracts.collateral ? String(collateralPrice) : price,
  ]);
  snapshot.timestamp = String((await server.getLatestLedger()).closeTime);
  await publishSnapshot(snapshot);
}

async function liquidate() {
  const liquidator = keys.liquidator.publicKey();
  const before = await position();
  if (before.view.health === null)
    throw Error("No debt yet: pay a supplier from the UI first");
  console.log("Before:", describe(before));
  // Mark the collateral down just enough to cross Blend's liquidation line.
  const target = BigInt(Math.round(Number(process.env.DEMO_TARGET_HEALTH ?? 0.95) * 1e7));
  const old = before.rows[0].price.price,
    shocked = (old * target) / before.view.health;
  const run = async () => {
    await setPrices(before.rows, shocked);
    console.log(
      `Collateral price marked down ${(100 - Number((shocked * 10000n) / old) / 100).toFixed(1)}%`,
    );
    const debts = before.rows
      .slice(1)
      .filter((r) => get(before.positions.liabilities, r.reserve.config.index) > 0n);
    const request = (percent) => ({
      auction_type: 0,
      user: m.contracts.controller,
      bid: debts.map((r) => r.id),
      lot: [m.contracts.collateral],
      percent,
    });
    // Blend rejects liquidations that are too small or too large; take the first it accepts.
    let percent;
    for (const p of [50, 40, 60, 30, 70, 25, 80, 20, 90, 100, 15, 10])
      try {
        await view(keys.liquidator, m.contracts.pool, "new_auction", request(p), "blendPool");
        percent = p;
        break;
      } catch {}
    if (!percent) throw Error("Blend accepted no liquidation size");
    const auction = await call(
      keys.liquidator,
      m.contracts.pool,
      "new_auction",
      request(percent),
      "blendPool",
    );
    const value = (map, side) =>
      before.rows.reduce((sum, r) => {
        const raw = get(map, r.id),
          rate = side === "lot" ? r.reserve.data.b_rate : r.reserve.data.d_rate,
          price = r.key === "collateral" ? shocked : r.price.price;
        return sum + (((raw * rate) / R) * price) / 10n ** BigInt(r.reserve.config.decimals);
      }, 0n);
    const bid = value(auction.bid, "bid"),
      lot = value(auction.lot, "lot");
    // Dutch auction: the lot grows 0→100% over 200 ledgers while the bid stays whole.
    let wait = 0;
    if (process.env.DEMO_FILL !== "now") {
      wait = Number((200n * bid * 102n + lot * 100n - 1n) / (lot * 100n));
      wait = Math.min(Math.max(wait, 0), 200);
    }
    console.log(
      `Auction opened for ${percent}% of the position at ledger ${auction.block}; filling at +${wait} ledgers (~${Math.ceil((wait * 5) / 60)} min).`,
    );
    for (;;) {
      const left = auction.block + wait - (await server.getLatestLedger()).sequence;
      if (left <= 0) break;
      console.log(`  ${left} ledgers until fill`);
      await delay(Math.min(left * 5000, 30000));
    }
    for (const r of debts)
      await sac(keys.usdIssuer, r.id, "mint", [a(liquidator), n(5000n * U)]);
    await call(
      keys.liquidator,
      m.contracts.pool,
      "submit",
      {
        from: liquidator,
        spender: liquidator,
        to: liquidator,
        requests: [
          { request_type: 6, address: m.contracts.controller, amount: 100n },
          ...debts.map((r) => ({ request_type: 5, address: r.id, amount: 5000n * U })),
          { request_type: 3, address: m.contracts.collateral, amount: 100000n * U },
        ],
      },
      "blendPool",
    );
    const after = await position();
    const seized = await tokenBalance(keys.admin, m.contracts.collateral, liquidator);
    console.log("After:", describe(after));
    console.log(`Liquidator ${liquidator} holds ${units(seized)} SIMRWA.`);
    console.log("Run `pnpm demo:refresh` to restore market prices.");
    save("evidence/demo-liquidation.json", {
      at: new Date().toISOString(),
      scope:
        "Real Blend V2 auction on testnet against the demo controller; collateral price markdown set by the synthetic fixture oracle; team-funded liquidator.",
      controller: m.contracts.controller,
      pool: m.contracts.pool,
      markdown: { from: String(old), to: String(shocked) },
      percent,
      fillDelayLedgers: wait,
      before: describe(before),
      after: describe(after),
      liquidator,
      receipts: evidence,
    });
  };
  await withPriceRecovery(recoveryPath(), priceSnapshot(before.rows), publishSnapshot, run);
}

async function status() {
  const [business, supplier] = await Promise.all([
    horizon(m.business),
    horizon(m.supplier),
  ]);
  const admission = await view(keys.admin, m.contracts.controller, "admission_status", {}, "treasury");
  const balance = (state, k) =>
    state?.balances.find((b) => b.asset_code === m.assets[k].code && b.asset_issuer === m.assets[k].issuer)
      ?.balance ?? "no trustline";
  console.log({
    controller: m.contracts.controller,
    routeApproved:
      admission.active && BigInt(admission.expires_at) > BigInt(Math.floor(Date.now() / 1000)),
    business: {
      address: m.business,
      SIMRWA: balance(business, "collateral"),
      SIMUSDC: balance(business, "usd"),
    },
    approver: m.approver,
    supplier: { address: m.supplier, SIMUSDC: balance(supplier, "usd") },
    position: describe(await position()),
  });
}

if (mode === "setup") await setup();
else {
  if (!m) throw Error("Run demo:setup first");
  if (mode === "fund") await fund();
  else if (mode === "refresh") await refresh();
  else if (mode === "restore") {
    await restorePriceRecovery(recoveryPath(), publishSnapshot);
    console.log(
      "Restored saved pre-markdown prices with their original timestamp.",
    );
  } else if (mode === "liquidate") await liquidate();
  else if (mode === "status") await status();
  else throw Error("Use setup, fund, status, refresh, restore or liquidate");
}
