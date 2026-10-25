import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import {
  S,
  server,
  rpcUrl,
  networkPassphrase,
  submit,
  call,
  view,
  sac,
  deploy,
  tokenBalance,
  save,
  evidence,
} from "./network.mjs";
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
  nav_decimals: 7,
  initial_nav_anchor: U,
};
const roles = [
  "admin",
  "borrower",
  "supplier",
  "liquidator",
  "outsider",
  "rwaIssuer",
  "usdIssuer",
];
mkdirSync(".demo-secrets", { recursive: true, mode: 0o700 });
chmodSync(".demo-secrets", 0o700);
const keypath = ".demo-secrets/keys.json";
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
  return BigInt(Math.floor(Date.now() / 1000) - 10);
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
  try {
    await fn();
  } catch (e) {
    if (!String(e.message).includes(error))
      throw new Error(`${label}: expected ${error}, got ${e.message}`);
    console.log(`✓ expected rejection: ${label} → ${error}`);
    evidence.push({
      label,
      expectedRejection: error,
      at: new Date().toISOString(),
      stage: "simulation",
    });
    return;
  }
  throw new Error(`${label}: unexpectedly succeeded`);
}
const invoice = () => randomBytes(32);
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
  const issuerState = await classicAccount(addresses.rwaIssuer);
  const accountStates = {};
  for (const role of ["borrower", "supplier", "liquidator", "outsider"])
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
  for (const role of ["borrower", "supplier", "liquidator", "outsider"]) {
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
  const oracle = await deploy(keys.admin, "oracle", { admin: addresses.admin });
  const credit = await deploy(keys.admin, "credit", {
    admin: addresses.admin,
    borrower: addresses.borrower,
    collateral_asset: collateral,
    debt_asset: debt,
    oracle,
    risk_config: risk,
  });
  for (const a of [addresses.borrower, credit, addresses.liquidator])
    await sac(keys.rwaIssuer, collateral, "set_authorized", [
      addr(a),
      S.nativeToScVal(true),
    ]);
  await sac(keys.rwaIssuer, collateral, "set_authorized", [
    addr(addresses.outsider),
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
  await sac(keys.usdIssuer, debt, "mint", [addr(credit), amount(3000n * U)]);
  for (const role of ["borrower", "liquidator", "outsider"]) {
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
  const d = {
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
  save(`deployments/${name}.json`, d);
  if (name === "interactive") save("frontend/public/deployment.json", d);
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
  const b0 = await tokenBalance(
      keys.admin,
      d.contracts.debt,
      addresses.borrower,
    ),
    s0 = await tokenBalance(keys.admin, d.contracts.debt, addresses.supplier);
  const ref = invoice();
  await call(keys.borrower, c, "draw_to_supplier", {
    borrower: addresses.borrower,
    supplier: addresses.supplier,
    invoice_ref: ref,
    amount: 800n * U,
  });
  assert.equal(
    await tokenBalance(keys.admin, d.contracts.debt, addresses.borrower),
    b0,
  );
  assert.equal(
    await tokenBalance(keys.admin, d.contracts.debt, addresses.supplier),
    s0 + 800n * U,
  );
  await expected("full withdrawal", "ExceedsMaxLtv", () =>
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
  await expected("healthy liquidation", "PositionHealthy", () =>
    call(keys.liquidator, c, "liquidate", {
      liquidator: addresses.liquidator,
      borrower: addresses.borrower,
      debt_amount: 50n * U,
    }),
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
      liquidator: addresses.outsider,
      borrower: addresses.borrower,
      debt_amount: 50n * U,
    }),
  );
  await call(keys.admin, c, "set_authorized_liquidator", {
    liquidator: addresses.outsider,
    approved: true,
  });
  await expected("issuer gate", "IssuerUnauthorized", () =>
    call(keys.outsider, c, "liquidate", {
      liquidator: addresses.outsider,
      borrower: addresses.borrower,
      debt_amount: 50n * U,
    }),
  );
  await call(keys.liquidator, c, "liquidate", {
    liquidator: addresses.liquidator,
    borrower: addresses.borrower,
    debt_amount: 500n * U,
  });
  const p = await view(keys.admin, c, "position", {
    borrower: addresses.borrower,
  });
  assert.equal(p.debt_amount, 300n * U);
  assert.equal(p.collateral_amount, 400n * U);
  assert.equal(
    await view(keys.admin, c, "health_factor_bps", {
      borrower: addresses.borrower,
    }),
    10200n,
  );
  save("deployments/payments-result.json", p);
}
async function recover(d, debt, collateral, loss) {
  const c = d.contracts.credit;
  await expected("recovery with outstanding debt", "OutstandingDebt", () =>
    call(keys.admin, c, "approve_collateral_release"),
  );
  await call(keys.borrower, c, "repay", {
    borrower: addresses.borrower,
    amount: debt,
  });
  await sac(keys.rwaIssuer, d.contracts.collateral, "set_authorized", [
    addr(c),
    S.nativeToScVal(true),
  ]);
  await call(keys.admin, c, "approve_collateral_release");
  const before = await tokenBalance(
    keys.admin,
    d.contracts.collateral,
    addresses.borrower,
  );
  await call(keys.borrower, c, "withdraw_recovered_collateral", {
    borrower: addresses.borrower,
  });
  assert.equal(
    await tokenBalance(keys.admin, d.contracts.collateral, addresses.borrower),
    before + collateral,
  );
  const p = await view(keys.admin, c, "position", {
    borrower: addresses.borrower,
  });
  assert.equal(p.debt_amount, 0n);
  assert.equal(p.collateral_amount, 0n);
  assert.equal(p.collateral_loss_amount, loss);
  assert.equal(p.impaired, true);
  assert.equal(await view(keys.admin, c, "release_approved"), false);
  await expected("recovery does not reopen borrowing", "PositionImpaired", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: invoice(),
      amount: U,
    }),
  );
  await expected("release cannot repeat", "ReleaseNotApproved", () =>
    call(keys.borrower, c, "withdraw_recovered_collateral", {
      borrower: addresses.borrower,
    }),
  );
}
async function freeze() {
  const d = await setup("freeze"),
    c = d.contracts.credit;
  await borrow(d);
  await sac(keys.rwaIssuer, d.contracts.collateral, "set_authorized", [
    addr(c),
    S.nativeToScVal(false),
  ]);
  await expected("vault freeze", "IssuerUnauthorized", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: invoice(),
      amount: 1n,
    }),
  );
  await call(keys.admin, c, "reconcile_collateral");
  await expected("recorded impairment", "PositionImpaired", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: invoice(),
      amount: 1n,
    }),
  );
  await call(keys.borrower, c, "repay", {
    borrower: addresses.borrower,
    amount: U,
  });
  const p = await view(keys.admin, c, "position", {
    borrower: addresses.borrower,
  });
  assert.equal(p.impaired, true);
  assert.equal(p.debt_amount, 799n * U);
  await recover(d, 799n * U, 1000n * U, 0n);
  save(
    "deployments/freeze-result.json",
    await view(keys.admin, c, "position", { borrower: addresses.borrower }),
  );
}
async function clawback() {
  const d = await setup("clawback"),
    c = d.contracts.credit;
  await borrow(d);
  await sac(keys.rwaIssuer, d.contracts.collateral, "clawback", [
    addr(c),
    amount(100n * U),
  ]);
  await expected("unreconciled shortfall", "CollateralShortfall", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: invoice(),
      amount: 1n,
    }),
  );
  await call(keys.admin, c, "reconcile_collateral");
  const p = await view(keys.admin, c, "position", {
    borrower: addresses.borrower,
  });
  assert.equal(p.collateral_amount, 900n * U);
  assert.equal(p.collateral_loss_amount, 100n * U);
  assert.equal(p.debt_amount, 800n * U);
  assert.equal(p.impaired, true);
  await call(keys.borrower, c, "repay", {
    borrower: addresses.borrower,
    amount: U,
  });
  await recover(d, 799n * U, 900n * U, 100n * U);
  save(
    "deployments/clawback-result.json",
    await view(keys.admin, c, "position", { borrower: addresses.borrower }),
  );
}
async function oracle() {
  const d = await setup("oracle"),
    c = d.contracts.credit;
  await borrow(d, 100n * U);
  for (const [label, price, offset, error] of [
    ["stale", U, -4000n, "NavStale"],
    ["abnormal", 13_000_000n, 0n, "NavDeviationTooLarge"],
    ["future", U, 3600n, "NavFuture"],
    ["zero", 0n, 0n, "NavInvalid"],
    ["negative", -1n, 0n, "NavInvalid"],
  ]) {
    await call(
      keys.admin,
      d.contracts.oracle,
      "publish",
      { price, timestamp: (await timestamp()) + offset },
      "oracle",
    );
    await expected(label, error, () =>
      call(keys.borrower, c, "draw_to_supplier", {
        borrower: addresses.borrower,
        supplier: addresses.supplier,
        invoice_ref: invoice(),
        amount: U,
      }),
    );
    await normal(d);
  }
  await call(
    keys.admin,
    d.contracts.oracle,
    "set_paused",
    { paused: true },
    "oracle",
  );
  await expected("oracle pause", "NavPaused", () =>
    call(keys.borrower, c, "draw_to_supplier", {
      borrower: addresses.borrower,
      supplier: addresses.supplier,
      invoice_ref: invoice(),
      amount: U,
    }),
  );
  await call(
    keys.admin,
    d.contracts.oracle,
    "set_paused",
    { paused: false },
    "oracle",
  );
  await normal(d);
  save(
    "deployments/oracle-result.json",
    await view(keys.admin, c, "position", { borrower: addresses.borrower }),
  );
}
let completed = false;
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
        `deployments/${process.argv[3] ?? "interactive"}.json`,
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
          [S.Operation.extendFootprintTtl({ extendTo: 100_000 })],
          true,
          `maintain instance ${id}`,
          new S.SorobanDataBuilder().setReadOnly([key]).build(),
        );
      }
    }
  }
  completed = true;
} finally {
  save(`deployments/evidence-${mode}-${Date.now()}.json`, {
    completed,
    actions: evidence,
  });
}
