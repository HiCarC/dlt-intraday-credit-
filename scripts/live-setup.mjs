// One-time testnet provisioning for the public live demo.
//   node scripts/live-setup.mjs          provision (idempotent per step, resumable)
//   node scripts/live-setup.mjs env      print the Vercel environment variables
//
// Creates: issuer accounts, TBILL (permissioned, KYC allowlist) + USDC + USDT demo tokens,
// the demo oracle/backstop fixture, an official Blend V2 pool (vendored release WASM),
// lending liquidity, a demo supplier and uploads the treasury controller WASM so every
// visitor can deploy their own controller instance from the browser.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { S, U, SPECS, rpc, invoke, classic, call, addr, i128, read, tokenBalance } from "../lib/live/core.mjs";
import { refreshPrices } from "../lib/live/prices.mjs";
import { REDSTONE, REFERENCES } from "../hosting/lib/redstone.mjs";
import { latestBill, RATINGS } from "../lib/live/treasury.mjs";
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

mkdirSync(".demo-secrets", { recursive: true, mode: 0o700 });
if (!existsSync(KEYS))
  writeFileSync(KEYS, JSON.stringify(Object.fromEntries(ROLES.map((r) => [r, S.Keypair.random().secret()])), null, 2), { mode: 0o600 });
const keys = Object.fromEntries(Object.entries(JSON.parse(readFileSync(KEYS, "utf8"))).map(([r, s]) => [r, S.Keypair.fromSecret(s)]));
const pub = Object.fromEntries(Object.entries(keys).map(([r, k]) => [r, k.publicKey()]));

if (process.argv[2] === "env") {
  console.log(`LIVE_RWA_ISSUER_SECRET=${keys.rwaIssuer.secret()}`);
  console.log(`LIVE_USD_ISSUER_SECRET=${keys.usdIssuer.secret()}`);
  console.log(`LIVE_ORACLE_SECRET=${keys.oraclePublisher.secret()}`);
  process.exit(0);
}

let m = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : null;
const state = m?._setup ?? {};
const contracts = { ...(m?.contracts ?? {}) };
const save = () => {
  m = buildManifest();
  const text = JSON.stringify(m, null, 2) + "\n";
  writeFileSync(MANIFEST, text);
};
const step = async (name, fn) => {
  if (state[name]) return console.log(`· ${name} (done)`);
  const r = await fn();
  state[name] = r ?? true;
  save();
  console.log(`✓ ${name}`);
};

const TBILL = new S.Asset("TBILL", pub.rwaIssuer);
const USDC = new S.Asset("USDC", pub.usdIssuer);
const USDT = new S.Asset("USDT", pub.usdIssuer);
const sha = (b) => createHash("sha256").update(b).digest();
const WASM = {
  pool: readFileSync("vendor/blend/pool.wasm"),
  treasury: readFileSync("contracts/wasm/blend_treasury.wasm"),
  oracle: readFileSync("contracts/wasm/blend_fixture.wasm"),
};

function ecmsHaircut(instrument) {
  const date = new Date().toISOString().slice(0, 10);
  const credit = creditAssessment(RATINGS, date);
  return scheduleHaircut({ category: 1, cqs: credit.cqs, residual: residualYears(instrument.maturityDate, date), coupon: "zero", date });
}
function buildManifest() {
  const inst = state.instrument && typeof state.instrument === "object" ? state.instrument : null;
  const risk = state.risk && typeof state.risk === "object" ? state.risk : null;
  return {
    interfaceVersion: "live-demo-v1",
    ...base,
    createdAt: m?.createdAt ?? new Date().toISOString(),
    guardian: pub.guardian,
    supplier: { name: "Acme Logistics Ltd.", address: pub.supplier },
    issuers: { rwa: pub.rwaIssuer, usd: pub.usdIssuer },
    oraclePublisher: pub.oraclePublisher,
    contracts,
    instrument: inst,
    assets: {
      collateral: {
        code: "TBILL",
        issuer: pub.rwaIssuer,
        name: inst ? `${inst.name} · CUSIP ${inst.cusip}` : "Tokenized US Treasury Bill",
        unit: "1.00 USD face value",
        reference: "U.S. Treasury Daily Treasury Bill Rates",
      },
      usd: { code: "USDC", issuer: pub.usdIssuer, name: "USD Coin (testnet demo)", reference: "RedStone USDC" },
      usdt: { code: "USDT", issuer: pub.usdIssuer, name: "Tether USD (testnet demo)", reference: "RedStone USDT0" },
    },
    risk: risk ?? { collateralFactor: 0.8, liabilityFactor: 1.0 },
    starterCashUsd: 10000,
    oraclePricing: { ...REDSTONE, references: REFERENCES, collateral: "U.S. Treasury Daily Treasury Bill Rates, interpolated to the days to maturity of the pledged bill" },
    wasm: {
      pool: sha(WASM.pool).toString("hex"),
      controller: sha(WASM.treasury).toString("hex"),
      oracle: sha(WASM.oracle).toString("hex"),
    },
    synthetic:
      "All tokens are testnet demo tokens with no value. TBILL mirrors a real US Treasury bill (see instrument) and is priced from official Treasury quotes, but it is not a security and confers no claim. USDC/USDT here are not Circle or Tether tokens.",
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

console.log("Provisioning live demo on Stellar testnet…");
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
await step("trustlines", async () => {
  await classic(base, keys.lender, [USDC, USDT].map((asset) => S.Operation.changeTrust({ asset })));
  await classic(base, keys.supplier, [USDC, USDT].map((asset) => S.Operation.changeTrust({ asset })));
});
await step("sacs", async () => {
  for (const [k, a] of [["collateral", TBILL], ["usd", USDC], ["usdt", USDT]]) {
    contracts[k] = a.contractId(base.networkPassphrase);
    try {
      await invoke(base, keys.admin, S.Operation.createStellarAssetContract({ asset: a }));
    } catch (e) {
      if (!/exist/i.test(e.message)) console.log(`  (${a.code} SAC: ${e.message})`);
    }
  }
});
await step("oracle", async () => {
  contracts.oracle = await deploy("oracle", { admin: pub.oraclePublisher });
});
await step("instrument", async () => latestBill("52-Week"));
await step("risk", async () => {
  const h = ecmsHaircut(state.instrument);
  return { haircut: h.haircut, collateralFactor: 1 - h.haircut, liabilityFactor: 1.0, schedule: h.source.id, bucket: h.bucket, at: new Date().toISOString() };
});
await step("prices:ecms", async () => {
  const r = await refreshPrices(buildManifest(), keys.oraclePublisher, { force: true });
  console.log(`  prices: ${r.status} ${r.collateral?.price ?? ""}`);
});
await step("pool:ecms", async () => {
  contracts.pool = await deploy("pool", {
    admin: pub.admin,
    name: "InstantRepo Demo",
    oracle: contracts.oracle,
    bstop_rate: 0,
    max_positions: 4,
    min_collateral: U,
    backstop_id: contracts.oracle,
    blnd_id: contracts.usd,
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
await step("reserves:ecms", async () => {
  for (const [k, metadata] of [
    // Blend collateral factor = 1 - ECMS valuation haircut (category I, CQS 1-2, [0,1), zero coupon)
    ["collateral", reserve(Math.round(state.risk.collateralFactor * 1e7), 9000000, 300000)],
    ["usd", reserve(9000000, 10000000, 300000)],
    ["usdt", reserve(9000000, 10000000, 300000)],
  ]) {
    await invoke(base, keys.admin, call(contracts.pool, "pool", "queue_set_reserve", { asset: contracts[k], metadata }));
    await invoke(base, keys.admin, call(contracts.pool, "pool", "set_reserve", { asset: contracts[k] }));
  }
});
await step("activatePool:ecms", () => invoke(base, keys.admin, call(contracts.pool, "pool", "set_status", { pool_status: 0 })));
await step("authorizePool:ecms", () =>
  invoke(base, keys.rwaIssuer, call(contracts.collateral, null, "set_authorized", [addr(contracts.pool), S.nativeToScVal(true, { type: "bool" })])),
);
await step("liquidity:ecms", async () => {
  const amount = 5_000_000n * U;
  await classic(base, keys.usdIssuer, [
    S.Operation.payment({ destination: pub.lender, asset: USDC, amount: "5000000" }),
    S.Operation.payment({ destination: pub.lender, asset: USDT, amount: "5000000" }),
  ]);
  for (const k of ["usd", "usdt"])
    await invoke(
      base,
      keys.lender,
      call(contracts.pool, "pool", "submit", {
        from: pub.lender,
        spender: pub.lender,
        to: pub.lender,
        requests: [{ request_type: 0, address: contracts[k], amount }],
      }),
    );
});
await step("treasuryWasm", async () => {
  await upload("treasury");
});
// Smoke check
const cfg = await read(base, contracts.pool, "pool", "get_config");
const cash = await tokenBalance(base, contracts.usd, contracts.pool);
console.log(`Pool oracle ${cfg.oracle === contracts.oracle ? "OK" : "MISMATCH"}, lending cash ${Number(cash / U).toLocaleString()} USDC`);
save();
writeFileSync("frontend/src/live-deployment.json", JSON.stringify({ ...m, _setup: undefined }, null, 2) + "\n");
console.log(`Manifest written to ${MANIFEST} and frontend/src/live-deployment.json`);
console.log("Next: node scripts/live-setup.mjs env   → add those variables to Vercel");
