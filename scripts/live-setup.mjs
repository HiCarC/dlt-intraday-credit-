// One-time testnet provisioning for the public live demo (euro setup).
//   node scripts/live-setup.mjs          provision (idempotent per step, resumable)
//   node scripts/live-setup.mjs env      print the Vercel environment variables
//
// Collateral: the ESM 3.375% 2030 digitally native note (Eurosystem-eligible, haircut category II),
// mirrored by the permissioned ESM2030 token (KYC allowlist). Use case: a bank pledges the note to
// its national central bank (ECMS) for intraday credit in central bank money, to settle a large
// outgoing payment before its inflows arrive. Cash leg: EUR, simulating central bank money (T2 /
// Pontes cash token), issued by the simulated NCB. Second debt reserve USDC (the controller requires
// two). Oracle base currency: EUR. Creates the oracle/backstop fixture, an official Blend V2 pool
// (vendored release WASM) standing in for the NCB credit facility (collateral factor = 1 - ECMS
// haircut, zero interest like Eurosystem intraday credit), the NCB's lending liquidity and a payee
// bank, and uploads the treasury controller WASM so every visitor can deploy their own controller.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { S, U, SPECS, rpc, invoke, classic, call, addr, read, tokenBalance } from "../lib/live/core.mjs";
import { refreshPrices } from "../lib/live/prices.mjs";
import { aaaCurves, curveOn, cashFlows, accrued, impliedSpread } from "../lib/live/eurodata.mjs";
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

// ESM 3.375% notes due 8 April 2030, the ESM's first digitally native note (DNN): issued on
// Clearstream D7, settled DvP in central bank money via the Eurosystem's Pontes (T2), Bundesbank as
// issuing and paying agent. ECB list of eligible marketable assets 20.11.2026: listed, EUR, CSD
// CLDE01, haircut 2.5 (category II: international organisations other than the EU).
const INSTRUMENT = {
  isin: "EU000A2SCA15",
  wkn: "A2SCA1",
  name: "ESM 3.375% notes due 8 April 2030 (digitally native note)",
  shortName: "ESM 3.375% 04/2030",
  issuer: "European Stability Mechanism (ESM)",
  issuerType: "International organisation (supranational), Luxembourg",
  pricingDate: "2026-10-26",
  issueDate: "2026-11-02",
  maturityDate: "2030-04-08",
  coupon: { rate: 3.375, frequency: 1, dayCount: "ACT/ACT (ICMA)", firstCouponDate: "2027-04-08" },
  couponType: "fixed",
  volumeEurMn: 1000,
  orderBookEurMn: 2200,
  currency: "EUR",
  haircutCategory: 2,
  euroAreaPublic: false,
  ratings: [
    { agency: "S&P Global", rating: "AAA" },
    { agency: "Moody's", rating: "Aaa" },
  ],
  listing: "Luxembourg Stock Exchange",
  infrastructure: {
    register: "Clearstream D7 (DLT issuance platform)",
    csd: "Clearstream Banking AG, Frankfurt (CBF, CSD code CLDE01)",
    settlement: "Eurosystem Pontes: DvP in central bank money, cash leg final in T2",
    agent: "Deutsche Bundesbank (issuing and paying agent)",
    leads: "DZ BANK, HSBC, Santander, Societe Generale",
  },
  reference: null,
  sources: {
    issuer: { title: "ESM, bond transactions", url: "https://www.esm.europa.eu/investors/esm-and-efsf/transactions" },
    press: {
      title: "ESM press release: first DLT-based bond settled on Pontes",
      url: "https://www.esm.europa.eu/press-releases/esm-first-european-supranational-issuer-settle-dlt-based-bond-issuance-eurosystems",
    },
    quote: { title: "onvista, exchange prices for EU000A2SCA15", url: "https://www.onvista.de/anleihen/EU000A2SCA15" },
  },
};
// Reference close for the fallback spread: gettex last 100.034 on 20.11.2026.
const REFERENCE_CLOSE = { date: "2026-11-20", clean: 100.034, venue: "gettex" };

mkdirSync(".demo-secrets", { recursive: true, mode: 0o700 });
if (!existsSync(KEYS))
  writeFileSync(KEYS, JSON.stringify(Object.fromEntries(ROLES.map((r) => [r, S.Keypair.random().secret()])), null, 2), { mode: 0o600 });
const keys = Object.fromEntries(Object.entries(JSON.parse(readFileSync(KEYS, "utf8"))).map(([r, s]) => [r, S.Keypair.fromSecret(s)]));
const pub = Object.fromEntries(Object.entries(keys).map(([r, k]) => [r, k.publicKey()]));

if (process.argv[2] === "env") {
  console.log(`LIVE_RWA_ISSUER_SECRET=${keys.rwaIssuer.secret()}`);
  console.log(`LIVE_USD_ISSUER_SECRET=${keys.usdIssuer.secret()}   # simulated NCB: issues EUR central bank money (and USDC)`);
  console.log(`LIVE_ORACLE_SECRET=${keys.oraclePublisher.secret()}`);
  process.exit(0);
}

const prev = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : null;
const state = prev?._setup ?? {};
const contracts = { ...(state.contractsCbm ?? {}) };
let m = null;
const save = () => {
  state.contractsCbm = contracts;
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

const BOND = new S.Asset("ESM2030", pub.rwaIssuer);
const CBM = new S.Asset("EUR", pub.usdIssuer);
const USDC = new S.Asset("USDC", pub.usdIssuer);
const sha = (b) => createHash("sha256").update(b).digest();
const WASM = {
  pool: readFileSync("vendor/blend/pool.wasm"),
  treasury: readFileSync("contracts/wasm/blend_treasury.wasm"),
  oracle: readFileSync("contracts/wasm/blend_fixture.wasm"),
};

function ecmsHaircut() {
  const date = new Date().toISOString().slice(0, 10);
  const credit = creditAssessment(INSTRUMENT.ratings, date, { euroAreaPublic: INSTRUMENT.euroAreaPublic });
  return scheduleHaircut({ category: INSTRUMENT.haircutCategory, cqs: credit.cqs, residual: residualYears(INSTRUMENT.maturityDate, date), coupon: INSTRUMENT.couponType, date });
}
function buildManifest() {
  const risk = state["risk:esm"] && typeof state["risk:esm"] === "object" ? state["risk:esm"] : null;
  return {
    interfaceVersion: "live-demo-v2",
    ...base,
    createdAt: new Date().toISOString(),
    currency: "EUR",
    guardian: pub.guardian,
    supplier: { name: "Bank B", role: "Payee's bank (T2 participant)", address: pub.supplier },
    issuers: { rwa: pub.rwaIssuer, cash: pub.usdIssuer },
    oraclePublisher: pub.oraclePublisher,
    contracts,
    instrument: { ...INSTRUMENT, reference: state["reference:esm"] ?? null },
    assets: {
      collateral: { code: "ESM2030", issuer: pub.rwaIssuer, name: `${INSTRUMENT.shortName} · ${INSTRUMENT.isin}`, unit: "EUR 1.00 nominal" },
      cash: { code: "EUR", issuer: pub.usdIssuer, name: "Euro central bank money (T2), simulated", issuerName: "National central bank (simulated)" },
      alt: { code: "USDC", issuer: pub.usdIssuer, name: "USD stablecoin (testnet demo)" },
    },
    risk,
    starterCash: 10000000,
    rates: { intraday: 0, source: "Eurosystem intraday credit is free of charge; unpaid at end of day = marginal lending facility" },
    oraclePricing: {
      base: "EUR",
      collateral: "Exchange price + accrued interest (dirty), per 1.00 nominal; fallback: ECB AAA curve + spread, less the Table 4 markdown",
      cash: "EUR central bank money = 1.00",
      alt: "USDC = 1 / ECB EUR/USD reference rate",
    },
    wasm: {
      pool: sha(WASM.pool).toString("hex"),
      controller: sha(WASM.treasury).toString("hex"),
      oracle: sha(WASM.oracle).toString("hex"),
    },
    synthetic:
      "Testnet demo tokens with no value. ESM2030 mirrors ESM note EU000A2SCA15 and is valued from market and ECB data, but confers no claim. EUR simulates central bank money and USDC is a demo token; neither has value.",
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
await step("trustlines:cbm", async () => {
  for (const who of ["lender", "supplier"]) {
    const ops = [];
    for (const a of [CBM, USDC]) if (!(await trusted(who, a))) ops.push(S.Operation.changeTrust({ asset: a }));
    if (ops.length) await classic(base, keys[who], ops);
  }
});
await step("sacs:cbm", async () => {
  for (const [k, a] of [["collateral", BOND], ["cash", CBM], ["alt", USDC]]) {
    contracts[k] = a.contractId(base.networkPassphrase);
    try {
      await invoke(base, keys.admin, S.Operation.createStellarAssetContract({ asset: a }));
    } catch (e) {
      if (!/exist/i.test(e.message)) console.log(`  (${a.code} SAC: ${e.message})`);
    }
  }
});
await step("reference:esm", async () => {
  const curves = await aaaCurves();
  const c = curveOn(curves, REFERENCE_CLOSE.date);
  const spread = impliedSpread(cashFlows(INSTRUMENT, REFERENCE_CLOSE.date), c, REFERENCE_CLOSE.clean + accrued(INSTRUMENT, REFERENCE_CLOSE.date));
  console.log(`  spread to AAA curve ${(spread * 1e4).toFixed(1)} bp on ${c.date}`);
  return { ...REFERENCE_CLOSE, curveDate: c.date, spread };
});
// Valued at a market price (no markdown), so the on-chain collateral factor is 1 - haircut.
// Without a market price the oracle publishes the marked-down theoretical price instead.
await step("risk:esm", async () => {
  const h = ecmsHaircut();
  return { haircut: h.haircut, collateralFactor: 1 - h.haircut, liabilityFactor: 1.0, schedule: h.source.id, bucket: h.bucket, category: "II", coupon: "fixed", at: new Date().toISOString() };
});
await step("oracle:cbm", async () => {
  contracts.oracle = await deploy("oracle", { admin: pub.oraclePublisher });
});
await step("prices:cbm", async () => {
  const r = await refreshPrices(buildManifest(), keys.oraclePublisher, { force: true });
  console.log(`  prices: ${r.status} ESM2030 ${r.collateral?.price} (${r.collateral?.method}) USDC ${r.alt?.price}`);
});
await step("pool:cbm", async () => {
  contracts.pool = await deploy("pool", {
    admin: pub.admin,
    name: "InstantRepo NCB credit",
    oracle: contracts.oracle,
    bstop_rate: 0,
    max_positions: 4,
    min_collateral: U,
    backstop_id: contracts.oracle,
    blnd_id: contracts.cash,
  });
});
const reserve = (c_factor, l_factor, r_base, r_one = 400000, r_two = 2000000, r_three = 10000000) => ({
  index: 0,
  decimals: 7,
  c_factor,
  l_factor,
  util: 8000000,
  max_util: 9500000,
  r_base,
  r_one,
  r_two,
  r_three,
  reactivity: 10,
  supply_cap: 1_000_000_000n * U,
  enabled: true,
});
await step("reserves:cbm", async () => {
  for (const [k, metadata] of [
    // Blend collateral factor = 1 - ECMS valuation haircut (category II, CQS 1-2, [3,5), fixed coupon)
    ["collateral", reserve(Math.round(state["risk:esm"].collateralFactor * 1e7), 9000000, 250000)],
    // Eurosystem intraday credit is free of charge; Blend requires r_base >= 0.01%, so the curve sits at that floor.
    ["cash", reserve(9000000, 10000000, 1000, 1000, 1000, 1000)],
    ["alt", reserve(9000000, 10000000, 250000)],
  ]) {
    await invoke(base, keys.admin, call(contracts.pool, "pool", "queue_set_reserve", { asset: contracts[k], metadata }));
    await invoke(base, keys.admin, call(contracts.pool, "pool", "set_reserve", { asset: contracts[k] }));
  }
});
await step("activatePool:cbm", () => invoke(base, keys.admin, call(contracts.pool, "pool", "set_status", { pool_status: 0 })));
await step("authorizePool:cbm", () =>
  invoke(base, keys.rwaIssuer, call(contracts.collateral, null, "set_authorized", [addr(contracts.pool), S.nativeToScVal(true, { type: "bool" })])),
);
await step("liquidity:cbm", async () => {
  await classic(base, keys.usdIssuer, [S.Operation.payment({ destination: pub.lender, asset: CBM, amount: "1000000000" })]);
  await invoke(
    base,
    keys.lender,
    call(contracts.pool, "pool", "submit", {
      from: pub.lender,
      spender: pub.lender,
      to: pub.lender,
      requests: [{ request_type: 0, address: contracts.cash, amount: 1_000_000_000n * U }],
    }),
  );
});
await step("treasuryWasm", async () => {
  await upload("treasury");
});
const cfg = await read(base, contracts.pool, "pool", "get_config");
const cash = await tokenBalance(base, contracts.cash, contracts.pool);
console.log(`Pool oracle ${cfg.oracle === contracts.oracle ? "OK" : "MISMATCH"}, lending cash ${Number(cash / U).toLocaleString()} EUR`);
save();
writeFileSync("frontend/src/live-deployment.json", JSON.stringify({ ...m, _setup: undefined }, null, 2) + "\n");
console.log(`Manifest written to ${MANIFEST} and frontend/src/live-deployment.json`);
