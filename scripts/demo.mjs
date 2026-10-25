import { requireTestnet } from "../lib/network-config.mjs";
requireTestnet();
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { publishResults } from "./publish-results.mjs";
import { execFileSync } from "node:child_process";
import {
  S,
  server,
  rpcUrl,
  networkPassphrase,
  submit,
  call as invokeCall,
  view,
  sac,
  deploy,
  tokenBalance,
  save,
  evidence,
  ledgerTimestamp,
} from "./network.mjs";
const runId = new Date().toISOString().replaceAll(":", "-");
const runDir = `docs/evidence/${runId}`;
let activeFixture;
const mode = process.argv[2] ?? "all";
const fixture = process.argv[3] ?? (mode === "setup" ? "interactive" : mode);
if (
  ![
    "setup",
    "payments",
    "freeze",
    "clawback",
    "oracle",
    "all",
    "refresh",
    "status",
    "maintain",
  ].includes(mode)
)
  throw new Error(
    "Use setup|payments|freeze|clawback|oracle|all|refresh|status|maintain",
  );
const U = 10_000_000n;
const risk = {
  max_ltv_bps: 8000,
  liquidation_threshold_bps: 9000,
  liquidation_bonus_bps: 200,
  nav_max_age_seconds: 3600n,
  nav_max_deviation_bps: 2000,
  initial_nav_anchor: U,
};
const roles = [
  "admin",
  "borrower",
  "supplier",
  "liquidator",
  "outsider",
  "issuerDenied",
  "rwaIssuer",
  "usdIssuer",
];
mkdirSync(".demo-secrets", { recursive: true, mode: 0o700 });
chmodSync(".demo-secrets", 0o700);
const keypath = ".demo-secrets/final2-keys.json";
let secrets = existsSync(keypath)
  ? JSON.parse(readFileSync(keypath, "utf8"))
  : {};
for (const role of roles)
  if (!secrets[role]) secrets[role] = S.Keypair.random().secret();
writeFileSync(keypath, JSON.stringify(secrets), { mode: 0o600 });
chmodSync(keypath, 0o600);
const keys = Object.fromEntries(
  roles.map((role) => [role, S.Keypair.fromSecret(secrets[role])]),
);
const addresses = Object.fromEntries(
  roles.map((role) => [role, keys[role].publicKey()]),
);
const addr = (x) => S.nativeToScVal(x, { type: "address" }),
  amount = (x) => S.nativeToScVal(x, { type: "i128" });
// Mock publication time only. Contracts independently validate ledger time.
async function timestamp() {
  return ledgerTimestamp();
}
async function ensureFunded() {
  for (const role of roles) {
    try {
      await server.getAccount(addresses[role]);
    } catch {
      const res = await fetch(
        `https://friendbot.stellar.org/?addr=${addresses[role]}`,
      );
      if (!res.ok)
        throw new Error(`Friendbot failed for ${role}: ${res.status}`);
      console.log(`Funded testnet ${role}`);
    }
  }
}
async function expected(label, error, fn) {
  const before = activeFixture ? await snapshot(activeFixture) : null;
  try {
    await fn();
  } catch (e) {
    if (!String(e.message).includes(error))
      throw new Error(`${label}: expected ${error}, got ${e.message}`);
    if (before)
      assert.deepEqual(
        await snapshot(activeFixture),
        before,
        `${label}: rollback`,
      );
    console.log(`✓ expected rejection: ${label} → ${error}`);
    evidence.push({
      label,
      expectedRejection: error,
      at: new Date().toISOString(),
      stage: e.stage ?? "simulation",
      diagnostics: e.message,
    });
    return;
  }
  throw new Error(`${label}: unexpectedly succeeded`);
}
async function call(key, id, method, args = {}, kind = "credit") {
  const value = await invokeCall(key, id, method, args, kind);
  if (method === "draw_to_supplier" && activeFixture?.contracts.credit === id) {
    const ref = Buffer.from(args.invoice_ref).toString("hex");
    if (!(activeFixture.invoiceRefs ??= []).includes(ref))
      activeFixture.invoiceRefs.push(ref);
    save(`${runDir}/${activeFixture.fixture}.json`, activeFixture);
    save(`deployments/${activeFixture.fixture}-final2.json`, activeFixture);
  }
  return value;
}
const invoice = () => {
  const ref = randomBytes(32);
  if (activeFixture)
    (activeFixture.attemptedInvoiceRefs ??= []).push(ref.toString("hex"));
  return ref;
};
async function classicAccount(address) {
  const response = await fetch(
    `https://horizon-testnet.stellar.org/accounts/${address}`,
  );
  if (!response.ok)
    throw new Error(`Cannot read testnet account: ${response.status}`);
  return response.json();
}
function baseUnits(text) {
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * U + BigInt(fraction.padEnd(7, "0"));
}
async function setup(name) {
  await ensureFunded();
  if (mode === "setup" && process.argv[4] === "00-accounts") return;
  const issuerState = await classicAccount(addresses.rwaIssuer);
  const accountStates = {};
  for (const role of [
    "borrower",
    "supplier",
    "liquidator",
    "outsider",
    "issuerDenied",
  ])
    accountStates[role] = await classicAccount(addresses[role]);
  const rwa = new S.Asset("MOCKRWA", addresses.rwaIssuer),
    usd = new S.Asset("MOCKUSD", addresses.usdIssuer);
  if (
    !issuerState.flags.auth_required ||
    !issuerState.flags.auth_revocable ||
    !issuerState.flags.auth_clawback_enabled
  ) {
    await submit(
      keys.rwaIssuer,
      [
        S.Operation.setOptions({
          setFlags:
            S.AuthRequiredFlag |
            S.AuthRevocableFlag |
            S.AuthClawbackEnabledFlag,
        }),
      ],
      false,
      "issuer flags before balances",
    );
  }
  const collateral = rwa.contractId(networkPassphrase),
    debt = usd.contractId(networkPassphrase);
  for (const asset of [rwa, usd]) {
    try {
      await server.getContractData(
        asset.contractId(networkPassphrase),
        S.xdr.ScVal.scvLedgerKeyContractInstance(),
      );
    } catch {
      await submit(
        keys.admin,
        [S.Operation.createStellarAssetContract({ asset })],
        true,
        `deploy ${asset.code} SAC`,
      );
    }
  }
  for (const role of [
    "borrower",
    "supplier",
    "liquidator",
    "outsider",
    "issuerDenied",
  ]) {
    const ops = [];
    for (const asset of [rwa, usd]) {
      const line = accountStates[role].balances.find(
        (x) => x.asset_code === asset.code && x.asset_issuer === asset.issuer,
      );
      if (asset.code === "MOCKRWA" && line && !line.is_clawback_enabled)
        throw new Error(
          `${role}: existing collateral trustline is not clawback-enabled; use fresh demo identities`,
        );
      if (!line || baseUnits(line.limit) < 1_000_000n * U)
        ops.push(S.Operation.changeTrust({ asset, limit: "1000000" }));
    }
    if (ops.length) await submit(keys[role], ops, false, `${role} trustlines`);
  }
  const debtIssuer = await classicAccount(addresses.usdIssuer);
  if (
    debtIssuer.flags.auth_required ||
    debtIssuer.flags.auth_revocable ||
    debtIssuer.flags.auth_clawback_enabled
  )
    throw new Error(
      "Debt issuer configuration mismatch; use fresh final-2 identities",
    );
  if (!debtIssuer.flags.auth_immutable)
    await submit(
      keys.usdIssuer,
      [S.Operation.setOptions({ setFlags: S.AuthImmutableFlag })],
      false,
      "immutable unrestricted debt issuer",
    );
  if (mode === "setup" && process.argv[4] === "10-assets") return;
  const stagePath = `deployments/${name}-staged-final2.json`;
  const staged =
    mode === "setup" && existsSync(stagePath)
      ? JSON.parse(readFileSync(stagePath, "utf8"))
      : null;
  if (
    staged &&
    (staged.contracts.collateral !== collateral ||
      staged.contracts.debt !== debt ||
      JSON.stringify(staged.addresses) !== JSON.stringify(addresses))
  )
    throw Error("Staged setup configuration mismatch");
  if (staged) {
    const expected = {
      admin: addresses.admin,
      borrower: addresses.borrower,
      collateral_asset: collateral,
      collateral_issuer: addresses.rwaIssuer,
      debt_asset: debt,
      debt_issuer: addresses.usdIssuer,
      oracle: staged.contracts.oracle,
      risk,
    };
    assert.deepEqual(
      await view(keys.admin, staged.contracts.credit, "config"),
      expected,
      "Staged constructor configuration mismatch",
    );
    for (const [kind, id] of [
      ["rwa_credit_line", staged.contracts.credit],
      ["mock_nav_oracle", staged.contracts.oracle],
    ]) {
      const entry = await server.getContractData(
        id,
        S.xdr.ScVal.scvLedgerKeyContractInstance(),
      );
      const onchain =
        entry.val.toJSON().contract_data.val.contract_instance.executable.wasm;
      const local = createHash("sha256")
        .update(readFileSync(`target/wasm32v1-none/release/${kind}.wasm`))
        .digest("hex");
      assert.equal(
        onchain,
        local,
        "Staged WASM mismatch; use a fresh fixture name",
      );
    }
  }
  const oracle =
    staged?.contracts.oracle ??
    (await deploy(keys.admin, "oracle", { admin: addresses.admin }));
  const credit =
    staged?.contracts.credit ??
    (await deploy(keys.admin, "credit", {
      config: {
        admin: addresses.admin,
        borrower: addresses.borrower,
        collateral_asset: collateral,
        collateral_issuer: addresses.rwaIssuer,
        debt_asset: debt,
        debt_issuer: addresses.usdIssuer,
        oracle,
        risk,
      },
    }));
  if (mode === "setup") {
    save(stagePath, {
      addresses,
      contracts: { collateral, debt, oracle, credit },
    });
    if (process.argv[4] === "20-deploy") return;
  }
  for (const a of [
    addresses.borrower,
    credit,
    addresses.liquidator,
    addresses.outsider,
  ]) {
    if ((await tokenView(collateral, "authorized", a)) !== true)
      await sac(keys.rwaIssuer, collateral, "set_authorized", [
        addr(a),
        S.nativeToScVal(true),
      ]);
  }
  if (
    (await tokenView(collateral, "authorized", addresses.issuerDenied)) !==
    false
  )
    await sac(keys.rwaIssuer, collateral, "set_authorized", [
      addr(addresses.issuerDenied),
      S.nativeToScVal(false),
    ]);
  const currentRwa = accountStates.borrower.balances.find(
    (x) => x.asset_code === "MOCKRWA" && x.asset_issuer === addresses.rwaIssuer,
  );
  const collateralNeeded =
    2000n * U - (currentRwa ? baseUnits(currentRwa.balance) : 0n);
  if (collateralNeeded > 0n)
    await sac(keys.rwaIssuer, collateral, "mint", [
      addr(addresses.borrower),
      amount(collateralNeeded),
    ]);
  const liquidityNeeded =
    3000n * U - (await tokenBalance(keys.admin, debt, credit));
  if (liquidityNeeded > 0n)
    await sac(keys.usdIssuer, debt, "mint", [
      addr(credit),
      amount(liquidityNeeded),
    ]);
  for (const role of ["borrower", "liquidator", "outsider", "issuerDenied"]) {
    const line = accountStates[role].balances.find(
      (x) =>
        x.asset_code === "MOCKUSD" && x.asset_issuer === addresses.usdIssuer,
    );
    const needed = 3000n * U - (line ? baseUnits(line.balance) : 0n);
    if (needed > 0n)
      await sac(keys.usdIssuer, debt, "mint", [
        addr(addresses[role]),
        amount(needed),
      ]);
  }
  await call(keys.admin, credit, "set_supplier", {
    supplier: addresses.supplier,
    approved: true,
  });
  await call(keys.admin, credit, "set_authorized_liquidator", {
    liquidator: addresses.liquidator,
    approved: true,
  });
  await call(keys.admin, credit, "set_authorized_liquidator", {
    liquidator: addresses.issuerDenied,
    approved: true,
  });
  const d = {
    interfaceVersion: "final-2",
    assets: {
      collateral: {
        code: "MOCKRWA",
        issuer: addresses.rwaIssuer,
        sac: collateral,
      },
      debt: { code: "MOCKUSD", issuer: addresses.usdIssuer, sac: debt },
    },
    network: "testnet",
    networkPassphrase,
    rpcUrl,
    fixture: name,
    createdAt: new Date().toISOString(),
    protocolVersion: (await server.getLatestLedger()).protocolVersion,
    addresses,
    contracts: { collateral, debt, oracle, credit },
    risk,
  };
  await normal(d);
  activeFixture = d;
  save(`${runDir}/${name}.json`, d);
  save(`deployments/${name}-final2.json`, d);
  if (name === "interactive") {
    save("frontend/public/deployment.json", d);
    save("deployments/interactive-final2.json", d);
  }
  return d;
}
async function normal(d) {
  await call(
    keys.admin,
    d.contracts.oracle,
    "publish",
    { price: U, timestamp: await timestamp() },
    "oracle",
  );
  await call(keys.admin, d.contracts.credit, "accept_nav");
}
async function borrow(d, total = 800n * U) {
  await call(keys.borrower, d.contracts.credit, "deposit_collateral", {
    borrower: addresses.borrower,
    amount: 1000n * U,
  });
  await call(keys.borrower, d.contracts.credit, "draw_to_supplier", {
    borrower: addresses.borrower,
    supplier: addresses.supplier,
    invoice_ref: invoice(),
    amount: total,
  });
}
async function payments() {
  const d = await setup("payments"),
    c = d.contracts.credit;
  await call(keys.borrower, c, "deposit_collateral", {
    borrower: addresses.borrower,
    amount: 1000n * U,
  });
  const borrowerCash = await tokenBalance(
    keys.admin,
    d.contracts.debt,
    addresses.borrower,
  );
  const supplierCash = await tokenBalance(
    keys.admin,
    d.contracts.debt,
    addresses.supplier,
  );
  const ref = invoice();
  await call(keys.borrower, c, "draw_to_supplier", {
    borrower: addresses.borrower,
    supplier: addresses.supplier,
    invoice_ref: ref,
    amount: 800n * U,
  });
  assert.equal(
    await tokenBalance(keys.admin, d.contracts.debt, addresses.borrower),
    borrowerCash,
  );
  assert.equal(
    await tokenBalance(keys.admin, d.contracts.debt, addresses.supplier),
    supplierCash + 800n * U,
  );
  assert.equal((await position(d)).debt_amount, 800n * U);
  await expected("full withdrawal", "LtvExceeded", () =>
    call(keys.borrower, c, "withdraw_collateral", {
      borrower: addresses.borrower,
      amount: 1000n * U,
    }),
  );
  await expected("invoice replay", "InvoiceAlreadyUsed", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: ref,
      amount: U,
    }),
  );
  const args = {
    liquidator: addresses.liquidator,
    borrower: addresses.borrower,
    debt_amount: 50n * U,
    min_collateral_out: 60n * U,
  };
  await expected("healthy liquidation", "NotLiquidatable", () =>
    call(keys.liquidator, c, "liquidate", args),
  );
  await call(
    keys.admin,
    d.contracts.oracle,
    "publish",
    { price: 8_500_000n, timestamp: await timestamp() },
    "oracle",
  );
  await call(keys.admin, c, "accept_nav");
  await expected("protocol gate", "UnauthorizedLiquidator", () =>
    call(keys.outsider, c, "liquidate", {
      ...args,
      liquidator: addresses.outsider,
    }),
  );
  await expected("issuer gate", "IssuerUnauthorized", () =>
    call(keys.issuerDenied, c, "liquidate", {
      ...args,
      liquidator: addresses.issuerDenied,
    }),
  );
  await sac(keys.rwaIssuer, d.contracts.collateral, "set_authorized", [
    addr(addresses.borrower),
    S.nativeToScVal(false),
  ]);
  const custody = await view(keys.admin, c, "custody_status");
  assert.equal(custody.vault_authorized, true);
  assert.equal((await position(d)).impaired, false);
  await expected("minimum output", "Slippage", () =>
    call(keys.liquidator, c, "liquidate", {
      ...args,
      min_collateral_out: 60n * U + 1n,
    }),
  );
  const paid = await call(keys.liquidator, c, "liquidate", args);
  assert.equal(paid, 60n * U);
  const p = await position(d);
  assert.equal(p.debt_amount, 750n * U);
  assert.equal(p.collateral_amount, 940n * U);
  assert.equal(
    await tokenBalance(keys.admin, d.contracts.collateral, c),
    940n * U,
  );
  assert.equal(
    await tokenView(d.contracts.collateral, "authorized", addresses.borrower),
    false,
  );
  assert.ok(
    (await view(keys.admin, c, "health_factor_bps", {
      borrower: addresses.borrower,
    })) <= 10000n,
  );
  save(`${runDir}/payments-result.json`, p);
}
async function freeze() {
  const d = await setup("freeze"),
    c = d.contracts.credit;
  await borrow(d, 400n * U);
  await sac(keys.rwaIssuer, d.contracts.collateral, "set_authorized", [
    addr(c),
    S.nativeToScVal(false),
  ]);
  await expected("vault freeze", "VaultUnauthorized", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: invoice(),
      amount: 1n,
    }),
  );
  assert.equal((await position(d)).impaired, false);
  await call(keys.admin, c, "mark_impaired", {
    reason: { tag: "VaultAuthorizationRevoked" },
  });
  await expected("stored impairment", "PositionImpaired", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: invoice(),
      amount: 1n,
    }),
  );
  await call(keys.admin, c, "set_paused", { paused: true });
  await call(
    keys.admin,
    d.contracts.oracle,
    "set_paused",
    { paused: true },
    "oracle",
  );
  await call(keys.borrower, c, "repay", {
    borrower: addresses.borrower,
    amount: 50n * U,
  });
  let p = await position(d);
  assert.equal(p.debt_amount, 350n * U);
  assert.equal(p.collateral_amount, 1000n * U);
  await sac(keys.rwaIssuer, d.contracts.collateral, "set_authorized", [
    addr(c),
    S.nativeToScVal(true),
  ]);
  await call(keys.admin, c, "set_paused", { paused: false });
  await call(
    keys.admin,
    d.contracts.oracle,
    "set_paused",
    { paused: false },
    "oracle",
  );
  p = await position(d);
  assert.equal(p.impaired, true);
  save(`${runDir}/freeze-result.json`, p);
}
async function clawback() {
  const d = await setup("clawback"),
    c = d.contracts.credit;
  await borrow(d, 400n * U);
  await sac(keys.rwaIssuer, d.contracts.collateral, "clawback", [
    addr(c),
    amount(100n * U),
  ]);
  assert.equal(
    await tokenBalance(keys.admin, d.contracts.collateral, c),
    900n * U,
  );
  assert.equal((await position(d)).collateral_amount, 1000n * U);
  await expected("shortfall", "CollateralShortfall", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: invoice(),
      amount: 1n,
    }),
  );
  assert.equal(await call(keys.admin, c, "reconcile_collateral"), 100n * U);
  let p = await position(d);
  assert.equal(p.collateral_amount, 900n * U);
  assert.equal(p.collateral_loss_amount, 100n * U);
  assert.equal(p.debt_amount, 400n * U);
  assert.equal(p.impaired, true);
  await expected("no second loss", "NoCollateralShortfall", () =>
    call(keys.admin, c, "reconcile_collateral"),
  );
  await call(keys.borrower, c, "repay", {
    borrower: addresses.borrower,
    amount: 50n * U,
  });
  p = await position(d);
  assert.equal(p.debt_amount, 350n * U);
  assert.equal(p.collateral_amount, 900n * U);
  assert.equal(p.collateral_loss_amount, 100n * U);
  save(`${runDir}/clawback-result.json`, p);
}
async function oracle() {
  const d = await setup("oracle"),
    c = d.contracts.credit;
  await borrow(d, 400n * U);
  for (const [label, price, offset, error] of [
    ["stale", U, -4000n, "NavStale"],
    ["deviation", 13_000_000n, 0n, "NavDeviation"],
    ["future", U, 3600n, "NavFuture"],
    ["zero", 0n, 0n, "InvalidNav"],
    ["negative", -1n, 0n, "InvalidNav"],
    ["pause", U, 0n, "OraclePaused"],
    ["unaccepted", 10_100_000n, 0n, "NavUnaccepted"],
  ]) {
    await normal(d);
    await call(
      keys.admin,
      d.contracts.oracle,
      "publish",
      { price, timestamp: (await timestamp()) + offset },
      "oracle",
    );
    if (label === "pause")
      await call(
        keys.admin,
        d.contracts.oracle,
        "set_paused",
        { paused: true },
        "oracle",
      );
    const ref = invoice();
    const args = {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: ref,
      amount: 1n,
    };
    await expected(label, error, () =>
      call(keys.borrower, c, "draw_to_supplier", args),
    );
    if (label !== "unaccepted")
      await expected(`${label} acceptance`, error, () =>
        call(keys.admin, c, "accept_nav"),
      );
    if (label === "pause")
      await call(
        keys.admin,
        d.contracts.oracle,
        "set_paused",
        { paused: false },
        "oracle",
      );
    if (label === "unaccepted") {
      await call(keys.admin, c, "accept_nav");
      assert.equal(
        (await view(keys.admin, c, "nav_status")).accepted.values[0].price,
        10_100_000n,
      );
    } else await normal(d);
    // Reuse the failed reference successfully: rejection never consumed it.
    await call(keys.borrower, c, "draw_to_supplier", args);
    await call(keys.borrower, c, "repay", {
      borrower: addresses.borrower,
      amount: 1n,
    });
  }
  save(`${runDir}/oracle-result.json`, await position(d));
}
async function position(d) {
  return view(keys.admin, d.contracts.credit, "position", {
    borrower: addresses.borrower,
  });
}
async function tokenView(asset, method, owner) {
  const account = await server.getAccount(addresses.admin);
  const tx = new S.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(new S.Contract(asset).call(method, addr(owner)))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw Error(sim.error);
  return S.scValToNative(sim.result.retval);
}
async function snapshot(d) {
  const p = await position(d);
  const balances = {};
  await Promise.all(
    Object.entries({
      collateral: d.contracts.collateral,
      debt: d.contracts.debt,
    }).flatMap(([asset, id]) =>
      [
        d.contracts.credit,
        addresses.borrower,
        addresses.supplier,
        addresses.liquidator,
        addresses.outsider,
        addresses.issuerDenied,
      ].map(async (owner) => {
        balances[`${asset}:${owner}`] = await tokenBalance(
          keys.admin,
          id,
          owner,
        );
      }),
    ),
  );
  return {
    position: p,
    balances,
    accepted: (await view(keys.admin, d.contracts.credit, "nav_status"))
      .accepted,
  };
}
let completed = false;
let failure;
try {
  if (mode === "setup") await setup(fixture);
  if (mode === "payments") await payments();
  if (mode === "freeze") await freeze();
  if (mode === "clawback") await clawback();
  if (mode === "oracle") await oracle();
  if (mode === "all") {
    await payments();
    await freeze();
    await clawback();
    await oracle();
    await setup("interactive");
  }
  if (["refresh", "status", "maintain"].includes(mode)) {
    const d = JSON.parse(
      readFileSync(
        `deployments/${process.argv[3] ?? "interactive"}-final2.json`,
        "utf8",
      ),
    );
    if (mode === "refresh") await normal(d);
    if (mode === "status")
      console.log(
        JSON.stringify(
          await view(keys.admin, d.contracts.credit, "position", {
            borrower: addresses.borrower,
          }),
          (_, v) => (typeof v === "bigint" ? v.toString() : v),
          2,
        ),
      );
    if (mode === "maintain") {
      for (const id of Object.values(d.contracts)) {
        const key = S.xdr.LedgerKey.contractData(
          new S.xdr.LedgerKeyContractData({
            contract: new S.Address(id).toScAddress(),
            key: S.xdr.ScVal.scvLedgerKeyContractInstance(),
            durability: S.xdr.ContractDataDurability.persistent,
          }),
        );
        await submit(
          keys.admin,
          [S.Operation.extendFootprintTtl({ extendTo: 1_555_200 })],
          true,
          `maintain instance ${id}`,
          new S.SorobanDataBuilder().setReadOnly([key]).build(),
        );
      }
    }
  }
  if (["payments", "freeze", "clawback", "all"].includes(mode))
    publishResults();
  completed = true;
} catch (error) {
  failure = { message: error.message, stage: error.stage ?? "setup-or-call" };
  throw error;
} finally {
  if (activeFixture)
    save(`${runDir}/${activeFixture.fixture}.json`, activeFixture);
  save(`${runDir}/manifest.json`, {
    actors: addresses,
    tools: Object.fromEntries(
      [
        ["rustc", ["--version"]],
        ["stellar", ["--version"]],
        ["node", ["--version"]],
        ["pnpm", ["--version"]],
      ].map(([cmd, args]) => [
        cmd,
        execFileSync(cmd, args, { encoding: "utf8" }).trim(),
      ]),
    ),
    failure,
    setupStage:
      mode === "setup" ? (process.argv[4] ?? "all-stages") : undefined,
    sourceDirty:
      execFileSync("git", ["status", "--porcelain"], {
        encoding: "utf8",
      }).trim().length > 0,
    sourceRevision: (await import("node:child_process"))
      .execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" })
      .trim(),
    wasmSha256: Object.fromEntries(
      ["rwa_credit_line", "mock_nav_oracle"].map((name) => [
        name,
        createHash("sha256")
          .update(readFileSync(`target/wasm32v1-none/release/${name}.wasm`))
          .digest("hex"),
      ]),
    ),
    network: "testnet",
    networkPassphrase,
    interfaceVersion: "final-2",
    mode,
    fixtures: evidence.filter((x) => x.label?.startsWith("deploy")),
    completed,
    actions: evidence,
  });
}
