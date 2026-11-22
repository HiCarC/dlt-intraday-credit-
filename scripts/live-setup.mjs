// One-time testnet provisioning for the public live demo (euro setup).
//   node scripts/live-setup.mjs          provision (idempotent per step, resumable)
//   node scripts/live-setup.mjs env      print the Vercel environment variables
//
// Collateral: a real German Bubill (Eurosystem-eligible, haircut category I), mirrored by the
// permissioned BUBILL token (KYC allowlist). Credit: EURC demo euro stablecoin; second debt
// reserve USDC (the controller requires two). Oracle base currency: EUR. Creates the demo
// oracle/backstop fixture, an official Blend V2 pool (vendored release WASM) whose BUBILL
// collateral factor is 1 - ECMS haircut, lending liquidity and a demo supplier, and uploads the
// treasury controller WASM so every visitor can deploy their own controller from the browser.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { S, U, SPECS, rpc, invoke, classic, call, addr, read, tokenBalance } from "../lib/live/core.mjs";
import { refreshPrices } from "../lib/live/prices.mjs";
import { RATINGS } from "../lib/live/eurodata.mjs";
import { scheduleHaircut, creditAssessment, residualYears } from "../lib/live/ecms.mjs";

const MANIFEST = "deployments/live-testnet.json";
const KEYS = ".demo-secrets/live-demo-keys.json";
const ROLES = ["admin", "rwaIssuer", "usdIssuer", "oraclePublisher", "guardian", "lender", "supplier"];
const base = {
  network: "testnet",
  networkPassphrase: S.Networks.TESTNET,
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
};

// German Federal Treasury discount paper, new 12-month issue (Finanzagentur, auction 16.11.2026;
// ECB list of eligible marketable assets 20.11.2026: L1A, EUR, CLDE01, haircut 0.5).
const INSTRUMENT = {
  isin: "DE000BU0E477",
  name: "German Federal Treasury discount paper (Bubill) 12M",
  shortName: "Bubill 16.11.2027",
  issuer: "Federal Republic of Germany (Deutsche Finanzagentur)",
  issueDate: "2026-11-16",
  maturityDate: "2027-11-16",
  auction: { date: "2026-11-16", settlementDate: "2026-11-18", averagePrice: 96.99073, averageYield: 3.077, lowestAcceptedPrice: 96.96891, volumeEurMn: 3500 },
  coupon: "zero",
  currency: "EUR",
  csd: "Clearstream Banking Frankfurt",
  haircutCategory: 1,
  source: "https://www.deutsche-finanzagentur.de/en/federal-securities/issuances/issuance-results",
};

mkdirSync(".demo-secrets", { recursive: true, mode: 0o700 });
if (!existsSync(KEYS))
  writeFileSync(KEYS, JSON.stringify(Object.fromEntries(ROLES.map((r) => [r, S.Keypair.random().secret()])), null, 2), { mode: 0o600 });
const keys = Object.fromEntries(Object.entries(JSON.parse(readFileSync(KEYS, "utf8"))).map(([r, s]) => [r, S.Keypair.fromSecret(s)]));
const pub = Object.fromEntries(Object.entries(keys).map(([r, k]) => [r, k.publicKey()]));

if (process.argv[2] === "env") {
  console.log(`LIVE_RWA_ISSUER_SECRET=${keys.rwaIssuer.secret()}`);
  console.log(`LIVE_USD_ISSUER_SECRET=${keys.usdIssuer.secret()}   # issues EURC and USDC`);
  console.log(`LIVE_ORACLE_SECRET=${keys.oraclePublisher.secret()}`);
  process.exit(0);
}

const prev = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : null;
const state = prev?._setup ?? {};
const contracts = { ...(state.contractsEur ?? {}) };
let m = null;
const save = () => {
  state.contractsEur = contracts;
  m = buildManifest();
  writeFileSync(MANIFEST, JSON.stringify(m, null, 2) + "\n");
};
const step = async (name, fn) => {
  if (state[name]) return console.log(`· ${name} (done)`);
  const r = await fn();
  state[name] = r ?? true;
  save();
  console.log(`✓ ${name}`);
};

const BUBILL = new S.Asset("BUBILL", pub.rwaIssuer);
const EURC = new S.Asset("EURC", pub.usdIssuer);
const USDC = new S.Asset("USDC", pub.usdIssuer);
const sha = (b) => createHash("sha256").update(b).digest();
const WASM = {
  pool: readFileSync("vendor/blend/pool.wasm"),
  treasury: readFileSync("contracts/wasm/blend_treasury.wasm"),
  oracle: readFileSync("contracts/wasm/blend_fixture.wasm"),
};

function ecmsHaircut() {
  const date = new Date().toISOString().slice(0, 10);
  const credit = creditAssessment(RATINGS, date, { euroAreaPublic: true });
  return scheduleHaircut({ category: 1, cqs: credit.cqs, residual: residualYears(INSTRUMENT.maturityDate, date), coupon: "zero", date });
}
function buildManifest() {
  const risk = state["risk:eur"] && typeof state["risk:eur"] === "object" ? state["risk:eur"] : null;
  return {
    interfaceVersion: "live-demo-v2",
    ...base,
    createdAt: new Date().toISOString(),
    currency: "EUR",
    guardian: pub.guardian,
    supplier: { name: "Acme Logistics GmbH", address: pub.supplier },
    issuers: { rwa: pub.rwaIssuer, cash: pub.usdIssuer },
    oraclePublisher: pub.oraclePublisher,
    contracts,
    instrument: INSTRUMENT,
    assets: {
      collateral: { code: "BUBILL", issuer: pub.rwaIssuer, name: `${INSTRUMENT.shortName} · ${INSTRUMENT.isin}`, unit: "EUR 1.00 face value" },
      cash: { code: "EURC", issuer: pub.usdIssuer, name: "Euro stablecoin (testnet demo)" },
      alt: { code: "USDC", issuer: pub.usdIssuer, name: "USD stablecoin (testnet demo)" },
    },
    risk,
    starterCash: 10000,
    oraclePricing: {
      base: "EUR",
      collateral: "ECB euro area AAA government yield curve + issue spread, at the bill's residual maturity",
      cash: "EURC = 1.00 EUR",
      alt: "USDC = 1 / ECB EUR/USD reference rate",
    },
    wasm: {
      pool: sha(WASM.pool).toString("hex"),
      controller: sha(WASM.treasury).toString("hex"),
      oracle: sha(WASM.oracle).toString("hex"),
    },
    synthetic:
      "Testnet demo tokens with no value. BUBILL mirrors German Bubill DE000BU0E477 and is valued from ECB data, but confers no claim. EURC/USDC here are not Circle tokens.",
    _setup: state,
  };
}

async function upload(kind) {
  const hash = sha(WASM[kind]);
  const key = S.xdr.LedgerKey.contractCode(new S.xdr.LedgerKeyContractCode({ hash }));
  const existing = await rpc(base).getLedgerEntries(key);
  if (existing.entries.length && Number(existing.entries[0].liveUntilLedgerSeq ?? 0) > (await rpc(base).getLatestLedger()).sequence) return hash;
  await invoke(base, keys.admin, S.Operation.uploadContractWasm({ wasm: WASM[kind] }));
  return hash;
}
async function deploy(kind, args) {
  const wasmHash = await upload(kind);
  const constructorArgs = SPECS[kind].funcArgsToScVals("__constructor", args);
  const { value } = await invoke(base, keys.admin, S.Operation.createCustomContract({ address: new S.Address(pub.admin), wasmHash, constructorArgs }));
  return value;
}

console.log("Provisioning live demo (EUR) on Stellar testnet…");
await step("fund", async () => {
  for (const [role, k] of Object.entries(pub)) {
    try {
      await rpc(base).getAccount(k);
    } catch {
      const r = await fetch(`https://friendbot.stellar.org/?addr=${k}`);
      if (!r.ok) throw new Error(`friendbot failed for ${role}`);
    }
  }
});
await step("issuerFlags", () =>
  classic(base, keys.rwaIssuer, [S.Operation.setOptions({ setFlags: S.AuthRequiredFlag | S.AuthRevocableFlag | S.AuthClawbackEnabledFlag })]),
);
const trusted = async (who, asset) => {
  const a = await (await fetch(`${base.horizonUrl}/accounts/${pub[who]}`)).json();
  return a.balances.some((b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer);
};
await step("trustlines:eur", async () => {
  for (const who of ["lender", "supplier"]) {
    const ops = [];
    for (const a of [EURC, USDC]) if (!(await trusted(who, a))) ops.push(S.Operation.changeTrust({ asset: a }));
    if (ops.length) await classic(base, keys[who], ops);
  }
});
await step("sacs:eur", async () => {
  for (const [k, a] of [["collateral", BUBILL], ["cash", EURC], ["alt", USDC]]) {
    contracts[k] = a.contractId(base.networkPassphrase);
    try {
      await invoke(base, keys.admin, S.Operation.createStellarAssetContract({ asset: a }));
    } catch (e) {
      if (!/exist/i.test(e.message)) console.log(`  (${a.code} SAC: ${e.message})`);
    }
  }
});
await step("risk:eur", async () => {
  const h = ecmsHaircut();
  return { haircut: h.haircut, collateralFactor: 1 - h.haircut, liabilityFactor: 1.0, schedule: h.source.id, bucket: h.bucket, category: "I", at: new Date().toISOString() };
});
await step("oracle:eur", async () => {
  contracts.oracle = await deploy("oracle", { admin: pub.oraclePublisher });
});
await step("prices:eur", async () => {
  const r = await refreshPrices(buildManifest(), keys.oraclePublisher, { force: true });
  console.log(`  prices: ${r.status} BUBILL ${r.collateral?.price} USDC ${r.alt?.price}`);
});
await step("pool:eur", async () => {
  contracts.pool = await deploy("pool", {
    admin: pub.admin,
    name: "InstantRepo EUR",
    oracle: contracts.oracle,
    bstop_rate: 0,
    max_positions: 4,
    min_collateral: U,
    backstop_id: contracts.oracle,
    blnd_id: contracts.cash,
  });
});
const reserve = (c_factor, l_factor, r_base) => ({
  index: 0,
  decimals: 7,
  c_factor,
  l_factor,
  util: 8000000,
  max_util: 9500000,
  r_base,
  r_one: 400000,
  r_two: 2000000,
  r_three: 10000000,
  reactivity: 10,
  supply_cap: 1_000_000_000n * U,
  enabled: true,
});
await step("reserves:eur", async () => {
  for (const [k, metadata] of [
    // Blend collateral factor = 1 - ECMS valuation haircut (category I, CQS 1-2, [0,1), zero coupon)
    ["collateral", reserve(Math.round(state["risk:eur"].collateralFactor * 1e7), 9000000, 250000)],
    ["cash", reserve(9000000, 10000000, 250000)],
    ["alt", reserve(9000000, 10000000, 250000)],
  ]) {
    await invoke(base, keys.admin, call(contracts.pool, "pool", "queue_set_reserve", { asset: contracts[k], metadata }));
    await invoke(base, keys.admin, call(contracts.pool, "pool", "set_reserve", { asset: contracts[k] }));
  }
});
await step("activatePool:eur", () => invoke(base, keys.admin, call(contracts.pool, "pool", "set_status", { pool_status: 0 })));
await step("authorizePool:eur", () =>
  invoke(base, keys.rwaIssuer, call(contracts.collateral, null, "set_authorized", [addr(contracts.pool), S.nativeToScVal(true, { type: "bool" })])),
);
await step("liquidity:eur", async () => {
  await classic(base, keys.usdIssuer, [S.Operation.payment({ destination: pub.lender, asset: EURC, amount: "5000000" })]);
  await invoke(
    base,
    keys.lender,
    call(contracts.pool, "pool", "submit", {
      from: pub.lender,
      spender: pub.lender,
      to: pub.lender,
      requests: [{ request_type: 0, address: contracts.cash, amount: 5_000_000n * U }],
    }),
  );
});
await step("treasuryWasm", async () => {
  await upload("treasury");
});
const cfg = await read(base, contracts.pool, "pool", "get_config");
const cash = await tokenBalance(base, contracts.cash, contracts.pool);
console.log(`Pool oracle ${cfg.oracle === contracts.oracle ? "OK" : "MISMATCH"}, lending cash ${Number(cash / U).toLocaleString()} EURC`);
save();
writeFileSync("frontend/src/live-deployment.json", JSON.stringify({ ...m, _setup: undefined }, null, 2) + "\n");
console.log(`Manifest written to ${MANIFEST} and frontend/src/live-deployment.json`);
