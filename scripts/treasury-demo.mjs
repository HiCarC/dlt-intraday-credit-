// Actual Blend V2 pool; deliberately synthetic assets, oracle and backstop data.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import assert from "node:assert/strict";
import { redstonePrices, REDSTONE, REFERENCES } from '../hosting/lib/redstone.mjs';
import {
  S,
  server,
  networkPassphrase,
  rpcUrl,
  submit,
  call,
  view,
  deploy,
  sac,
  tokenBalance,
  save,
  evidence,
} from "./network.mjs";
const mode = process.argv[2] ?? "all";
const path = process.env.TREASURY_MANIFEST ?? "deployments/blend-product-testnet.json";
if (networkPassphrase !== S.Networks.TESTNET) throw Error("Testnet only");
mkdirSync(".demo-secrets", {recursive:true,mode:0o700});
const keyFile=".demo-secrets/blend-product-keys.json";
if(!existsSync(keyFile)) writeFileSync(keyFile,JSON.stringify(Object.fromEntries(["admin","borrower","supplier","liquidator","rwaIssuer","usdIssuer","agent","guardian","oraclePublisher"].map(r=>[r,S.Keypair.random().secret()]))),{mode:0o600});
const secrets = JSON.parse(readFileSync(keyFile, "utf8"));
const keys = Object.fromEntries(
  Object.entries(secrets).map(([r, s]) => [r, S.Keypair.fromSecret(s)]),
);
const roles = Object.fromEntries(
  Object.entries(keys).map(([r, k]) => [r, k.publicKey()]),
);
const U = 10_000_000n;
const a = (x) => S.nativeToScVal(x, { type: "address" });
const n = (x) => S.nativeToScVal(x, { type: "i128" });
const stamp = async () => BigInt((await server.getLatestLedger()).closeTime);
const priceMap = (ids) =>
  new Map(
    ids
      .sort((x, y) => Buffer.compare(a(x).toXDR(), a(y).toXDR()))
      .map((id) => [id, U]),
  );
let m = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
let complete = false;
function checkpoint() {
  save(path, m);
  if (m) save(`deployments/treasury/${m.contracts.controller}.json`, m);
  if(path === "deployments/blend-product-testnet.json") {
  save("frontend/public/treasury-deployment.json", m);
  save("frontend/public/deployment.json", m);
  save("hosting/lib/manifest.json",m);
  save("hosting/public/deployment.json",m);
  }
  save(`evidence/treasury-testnet-${mode}.json`, {
    at: new Date().toISOString(),
    manifest: path,
    receipts: evidence,
    passed: ["run", "all"].includes(mode) ? complete : null,
    scenarioExecuted: ["run", "all"].includes(mode),
    scope:
      "Actual Blend pool WASM, synthetic tokens and fixture services. CLI signers, not Freighter.",
    contracts: m?.contracts,
    wasm: m?.wasm,
  });
  if (complete)
    save("evidence/treasury-testnet-latest.json", {
      at: new Date().toISOString(),
      passed: true,
      manifest: path,
      scope:
        "Actual Blend pool WASM, synthetic assets and dependencies; CLI signers.",
      receipts: evidence,
      contracts: m.contracts,
      wasm: m.wasm,
    });
}
async function setup() {
  for (const key of Object.values(keys)) {
    try { await server.getAccount(key.publicKey()); } catch { const response=await fetch(`https://friendbot.stellar.org/?addr=${key.publicKey()}`); if(!response.ok)throw Error('Testnet account funding failed'); }
  }
  await submit(keys.rwaIssuer,[S.Operation.setOptions({setFlags:S.AuthRequiredFlag|S.AuthRevocableFlag|S.AuthClawbackEnabledFlag})],false,'configure collateral issuer');
  const collateral = new S.Asset("SIMRWA", roles.rwaIssuer),
    usd = new S.Asset("SIMUSDC", roles.usdIssuer),
    usdt = new S.Asset("SIMUSDT0", roles.usdIssuer);
  for (const asset of [collateral, usd, usdt]) {
    for (const role of ["borrower", "supplier", "liquidator"]) {
      const state = await (
        await fetch(
          `https://horizon-testnet.stellar.org/accounts/${roles[role]}`,
        )
      ).json();
      if (
        !state.balances.some(
          (x) => x.asset_code === asset.code && x.asset_issuer === asset.issuer,
        )
      )
        await submit(
          keys[role],
          [S.Operation.changeTrust({ asset })],
          false,
          `trust ${role} ${asset.code}`,
        );
    }
    const id = asset.contractId(networkPassphrase);
    try {
      await server.getContractData(
        id,
        S.xdr.ScVal.scvLedgerKeyContractInstance(),
        S.rpc.Durability.Persistent,
      );
    } catch {
      await submit(
        keys.admin,
        [S.Operation.createStellarAssetContract({ asset })],
        true,
        `create ${asset.code} SAC`,
      );
    }
  }
  const contracts = {
    collateral: collateral.contractId(networkPassphrase),
    usd: usd.contractId(networkPassphrase),
    usdt: usdt.contractId(networkPassphrase),
  };
  const prices = () => priceMap(Object.values(contracts).slice(0, 3));
  contracts.services = await deploy(keys.admin, "blendFixture", {
    admin: roles.oraclePublisher,
  });
  const oraclePricing = path === 'deployments/blend-product-testnet.json'
    ? {...REDSTONE,label:'RedStone mainnet reference prices relayed to synthetic testnet assets',references:REFERENCES} : undefined;
  const initialQuotes = oraclePricing ? await redstonePrices({networkPassphrase,contracts,oraclePricing}) : null;
  await call(
    keys.oraclePublisher,
    contracts.services,
    "set_prices",
    { prices: initialQuotes?.prices ?? prices(), timestamp: initialQuotes?.timestamp ?? await stamp() },
    "blendFixture",
  );
  contracts.pool = await deploy(keys.admin, "blendPool", {
    admin: roles.admin,
    name: "SYNTHETIC Treasury integration",
    oracle: contracts.services,
    bstop_rate: 0,
    max_positions: 5,
    min_collateral: U,
    backstop_id: contracts.services,
    blnd_id: contracts.usd,
  });
  for (const id of [contracts.collateral, contracts.usd, contracts.usdt]) {
    await call(
      keys.admin,
      contracts.pool,
      "queue_set_reserve",
      {
        asset: id,
        metadata: {
          index: 0,
          decimals: 7,
          c_factor: 8000000,
          l_factor: 9000000,
          util: 7500000,
          max_util: 9500000,
          r_base: 100000,
          r_one: 400000,
          r_two: 2000000,
          r_three: 10000000,
          reactivity: 10,
          supply_cap: 1_000_000n * U,
          enabled: true,
        },
      },
      "blendPool",
    );
    await call(
      keys.admin,
      contracts.pool,
      "set_reserve",
      { asset: id },
      "blendPool",
    );
  }
  await call(
    keys.admin,
    contracts.pool,
    "set_status",
    { pool_status: 0 },
    "blendPool",
  );
  const poolHash = createHash("sha256")
    .update(readFileSync("vendor/blend/pool.wasm"))
    .digest();
  contracts.controller = await deploy(keys.admin, "treasury", {
    business: roles.borrower,
    approver: roles.admin,
    pool: contracts.pool,
    pool_hash: poolHash,
    collateral: contracts.collateral,
    debts: [contracts.usd, contracts.usdt],
    oracle: contracts.services,
    guardian: roles.guardian,
  });
  const adminTx = new S.TransactionBuilder(await server.getAccount(roles.admin),{fee:"100",networkPassphrase}).addOperation(new S.Contract(contracts.collateral).call("admin")).setTimeout(60).build();
  const adminRead = await server.simulateTransaction(adminTx);
  if (S.rpc.Api.isSimulationError(adminRead)||!adminRead.result) throw Error("Token admin unavailable");
  const currentAdmin = S.scValToNative(adminRead.result.retval);
  if (currentAdmin === roles.rwaIssuer) await sac(keys.rwaIssuer, contracts.collateral, "set_admin", [a(roles.agent)]);
  else assert.equal(currentAdmin,roles.agent,"Unexpected collateral admin");
  for (const role of ["borrower", "supplier", "liquidator"])
    await sac(keys.agent, contracts.collateral, "set_authorized", [
      a(roles[role]),
      S.nativeToScVal(true, { type: "bool" }),
    ]);
  for (const id of [contracts.pool, contracts.controller])
    await sac(keys.agent, contracts.collateral, "set_authorized", [
      a(id),
      S.nativeToScVal(true, { type: "bool" }),
    ]);
  await sac(keys.agent, contracts.collateral, "mint", [
    a(roles.borrower),
    n(5000n * U),
  ]);
  for (const asset of [contracts.usd, contracts.usdt]) {
    await sac(keys.usdIssuer, asset, "mint", [
      a(roles.borrower),
      n(20000n * U),
    ]);
    await call(
      keys.borrower,
      contracts.pool,
      "submit",
      {
        from: roles.borrower,
        spender: roles.borrower,
        to: roles.borrower,
        requests: [{ request_type: 0, address: asset, amount: 10000n * U }],
      },
      "blendPool",
    );
  }
  await call(keys.admin,contracts.controller,"approve_route",{expires_at:(await stamp())+604800n,evidence_hash:S.hash(Buffer.from("Synthetic testnet route; no regulatory approval"))},"treasury");
  m = {
    interfaceVersion: "blend-product-v1",
    agent: roles.agent,
    guardian: roles.guardian,
    oraclePublisher: roles.oraclePublisher,
    monitorStartLedger: (await server.getLatestLedger()).sequence,
    network: "testnet",
    networkPassphrase,
    rpcUrl,
    createdAt: new Date().toISOString(),
    business: roles.borrower,
    approver: roles.admin,
    supplier: roles.supplier,
    contracts,
    assets: {
      collateral: {
        label: "SIMRWA — synthetic, no security backing",
        code: "SIMRWA",
        issuer: roles.rwaIssuer,
      },
      usd: {
        label: "SIMUSDC — synthetic, not Circle USDC",
        code: "SIMUSDC",
        issuer: roles.usdIssuer,
      },
      usdt: {
        label: "SIMUSDT0 — synthetic, not USDT0",
        code: "SIMUSDT0",
        issuer: roles.usdIssuer,
      },
    },
    productionEnabled: false,
    ...(oraclePricing ? { oraclePricing } : {}),
    synthetic: [
      "all tokens",
      oraclePricing ? "testnet publisher relay of RedStone mainnet prices; not direct provider verification" : "oracle prices",
      "backstop pool_data response",
      "team-funded lending liquidity",
    ],
    wasm: {
      pool: poolHash.toString("hex"),
      controller: createHash("sha256")
        .update(
          readFileSync("target/wasm32v1-none/release/blend_treasury.wasm"),
        )
        .digest("hex"),
      services: createHash("sha256")
        .update(readFileSync("target/wasm32v1-none/release/blend_fixture.wasm"))
        .digest("hex"),
    },
  };
  checkpoint();
}
async function refresh() {
  const mirrored = m.oraclePricing?.mode === REDSTONE.mode ? await redstonePrices(m) : null;
  if (m.oraclePricing && !mirrored) throw Error('Unsupported oracle pricing mode');
  await call(
    keys.oraclePublisher,
    m.contracts.services,
    "set_prices",
    {
      prices: mirrored?.prices ?? priceMap([
        m.contracts.collateral,
        m.contracts.usd,
        m.contracts.usdt,
      ]),
      timestamp: mirrored?.timestamp ?? await stamp(),
    },
    "blendFixture",
  );
  if(mirrored) save('evidence/redstone-price-relay-latest.json',{...mirrored.evidence,receipts:evidence});
}
async function run() {
  await refresh();
  await call(
    keys.borrower,
    m.contracts.controller,
    "supply",
    { amount: 1000n * U },
    "treasury",
  );
  for (const asset of [m.contracts.usd, m.contracts.usdt]) {
    const payment = {
      business: m.business,
      controller: m.contracts.controller,
      pool: m.contracts.pool,
      network: S.hash(Buffer.from(networkPassphrase)),
      recipient: m.supplier,
      asset,
      amount: 100n * U,
      invoice: randomBytes(32),
      version: 1,
      expires: (await stamp()) + 600n,
      nonce: randomBytes(32),
    };
    await call(
      keys.admin,
      m.contracts.controller,
      "approve_payment",
      { payment },
      "treasury",
    );
    const before = await tokenBalance(keys.admin, asset, m.supplier),
      wallet = await tokenBalance(keys.admin, asset, m.business);
    await call(
      keys.borrower,
      m.contracts.controller,
      "pay",
      { payment },
      "treasury",
    );
    assert.equal(
      (await tokenBalance(keys.admin, asset, m.supplier)) - before,
      100n * U,
    );
    assert.equal(await tokenBalance(keys.admin, asset, m.business), wallet);
    assert(
      await view(
        keys.admin,
        m.contracts.controller,
        "invoice_used",
        { invoice: payment.invoice },
        "treasury",
      ),
    );
    const debt = await view(
      keys.admin,
      m.contracts.controller,
      "debt",
      { asset },
      "treasury",
    );
    assert(debt >= 100n * U);
    await call(
      keys.borrower,
      m.contracts.controller,
      "repay",
      { asset, max_amount: 110n * U, close: true },
      "treasury",
    );
    assert.equal(
      await view(
        keys.admin,
        m.contracts.controller,
        "debt",
        { asset },
        "treasury",
      ),
      0n,
    );
  }
  await call(
    keys.borrower,
    m.contracts.controller,
    "withdraw",
    { amount: 1000n * U },
    "treasury",
  );
  for (const [kind, id] of [
    ["pool", m.contracts.pool],
    ["controller", m.contracts.controller],
    ["services", m.contracts.services],
  ]) {
    const instance = await server.getContractData(
      id,
      S.xdr.ScVal.scvLedgerKeyContractInstance(),
      S.rpc.Durability.Persistent,
    );
    const actual =
      instance.val.contractData.val.instance.executable.wasmHash.toString(
        "hex",
      );
    assert.equal(actual, m.wasm[kind]);
  }
  complete = true;
  checkpoint();
  console.log(
    "Verified both synthetic debt routes and deployed code identities. Production routes remain blocked.",
  );
}
async function replaceController() {
  const contracts = { ...m.contracts };
  contracts.controller = await deploy(keys.admin, "treasury", {
    business: m.business,
    approver: m.approver,
    pool: contracts.pool,
    pool_hash: Buffer.from(m.wasm.pool, "hex"),
    collateral: contracts.collateral,
    debts: [contracts.usd, contracts.usdt],
    oracle: contracts.services,
    guardian: roles.guardian,
  });
  await sac(keys.agent, contracts.collateral, "set_authorized", [
    a(contracts.controller),
    S.nativeToScVal(true, { type: "bool" }),
  ]);
  m = {
    ...m,
    createdAt: new Date().toISOString(),
    contracts,
    wasm: {
      ...m.wasm,
      controller: createHash("sha256")
        .update(
          readFileSync("target/wasm32v1-none/release/blend_treasury.wasm"),
        )
        .digest("hex"),
    },
  };
  checkpoint();
}
try {
  if (mode === "controller") await replaceController();
  if (mode === "setup" || mode === "all") await setup();
  if (mode === "refresh") await refresh();
  if (mode === "run" || mode === "all") await run();
} finally {
  if (m) checkpoint();
}
