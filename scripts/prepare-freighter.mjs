import { requireTestnet } from "../lib/network-config.mjs";
requireTestnet();
// Prepare a separate test fixture for an existing, explicitly selected public
// Freighter address. The wallet owner signs its own deposits/draws/repayments.
// Never import or copy an existing wallet's secrets.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import {
  S,
  server,
  networkPassphrase,
  rpcUrl,
  deploy,
  submit,
  call,
  sac,
  save,
  evidence,
  ledgerTimestamp,
  tokenBalance,
} from "./network.mjs";
const borrower = process.argv[2];
if (!S.StrKey.isValidEd25519PublicKey(borrower ?? ""))
  throw Error("Provide the public G-address connected in Freighter.");
const base = JSON.parse(
  readFileSync("deployments/final2-probe-final2.json", "utf8"),
);
const admin = process.argv[3] ?? base.addresses.admin;
if (
  !S.StrKey.isValidEd25519PublicKey(admin) ||
  admin === borrower ||
  Object.entries(base.addresses).some(
    ([role, address]) => role !== "admin" && address === admin,
  )
)
  throw Error("Provide a distinct public admin G-address");
const externalAdmin = admin !== base.addresses.admin;
if (externalAdmin) {
  try {
    await server.getAccount(admin);
  } catch {
    const response = await fetch(
      `https://friendbot.stellar.org/?addr=${admin}`,
    );
    if (!response.ok) throw Error(`Fund testnet admin: ${response.status}`);
  }
}
const secrets = JSON.parse(
  readFileSync(".demo-secrets/final2-keys.json", "utf8"),
);
const key = (role) => S.Keypair.fromSecret(secrets[role]);
const U = 10_000_000n;
// Isolated recipient prevents other acceptance fixtures from changing its balance.
const supplierKeyPath = ".demo-secrets/freighter-final2-supplier.json";
if (!existsSync(supplierKeyPath))
  writeFileSync(
    supplierKeyPath,
    JSON.stringify({ secret: S.Keypair.random().secret() }),
    { mode: 0o600 },
  );
const supplierKey = S.Keypair.fromSecret(
  JSON.parse(readFileSync(supplierKeyPath, "utf8")).secret,
);
const supplier = supplierKey.publicKey();
try {
  await server.getAccount(supplier);
} catch {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${supplier}`);
  if (!res.ok) throw Error("Could not fund isolated testnet supplier");
}
const supplierAccount = await fetch(
  `https://horizon-testnet.stellar.org/accounts/${supplier}`,
).then((r) => r.json());
if (
  !supplierAccount.balances.some(
    (line) =>
      line.asset_code === "MOCKUSD" &&
      line.asset_issuer === base.addresses.usdIssuer,
  )
)
  await submit(
    supplierKey,
    [
      S.Operation.changeTrust({
        asset: new S.Asset("MOCKUSD", base.addresses.usdIssuer),
        limit: "1000000",
      }),
    ],
    false,
    "isolated supplier trustline",
  );

if (Object.values(base.addresses).includes(borrower))
  throw Error(
    "Use a distinct existing Freighter wallet for this separate fixture.",
  );
const account = await fetch(
  `https://horizon-testnet.stellar.org/accounts/${borrower}`,
).then((r) => {
  if (!r.ok)
    throw Error("Fund the existing Freighter account on testnet first.");
  return r.json();
});
for (const [code, issuer] of [
  ["MOCKRWA", base.addresses.rwaIssuer],
  ["MOCKUSD", base.addresses.usdIssuer],
]) {
  const line = account.balances.find(
    (x) => x.asset_code === code && x.asset_issuer === issuer,
  );
  if (!line)
    throw Error(`Missing ${code} trustline: use /freighter-test.html first.`);
  if (code === "MOCKRWA" && !line.is_clawback_enabled)
    throw Error("Collateral trustline must have clawback enabled.");
}
let completed = false;
try {
  const oracle = await deploy(key("admin"), "oracle", {
    admin,
  });
  const credit = await deploy(key("admin"), "credit", {
    config: {
      admin,
      borrower,
      collateral_asset: base.contracts.collateral,
      collateral_issuer: base.addresses.rwaIssuer,
      debt_asset: base.contracts.debt,
      debt_issuer: base.addresses.usdIssuer,
      oracle,
      risk: {
        ...base.risk,
        nav_max_age_seconds: BigInt(base.risk.nav_max_age_seconds),
        initial_nav_anchor: BigInt(base.risk.initial_nav_anchor),
      },
    },
  });
  const addr = (x) => S.nativeToScVal(x, { type: "address" }),
    amt = (x) => S.nativeToScVal(x, { type: "i128" });
  for (const holder of [borrower, credit])
    await sac(key("rwaIssuer"), base.contracts.collateral, "set_authorized", [
      addr(holder),
      S.nativeToScVal(true),
    ]);
  await sac(key("rwaIssuer"), base.contracts.collateral, "mint", [
    addr(borrower),
    amt(1000n * U),
  ]);
  for (const holder of [borrower, credit])
    await sac(key("usdIssuer"), base.contracts.debt, "mint", [
      addr(holder),
      amt(3000n * U),
    ]);
  if (!externalAdmin) {
    await call(key("admin"), credit, "set_supplier", {
      supplier,
      approved: true,
    });
    await call(key("admin"), credit, "set_authorized_liquidator", {
      liquidator: base.addresses.liquidator,
      approved: true,
    });
    await call(
      key("admin"),
      oracle,
      "publish",
      { price: U, timestamp: await ledgerTimestamp() },
      "oracle",
    );
    await call(key("admin"), credit, "accept_nav");
  }
  const d = {
    ...base,
    fixture: "freighter",
    createdAt: new Date().toISOString(),
    protocolVersion: (await server.getLatestLedger()).protocolVersion,
    rpcUrl,
    networkPassphrase,
    addresses: { ...base.addresses, borrower, admin, supplier },
    externalAdminSetupRequired: externalAdmin,
    contracts: { ...base.contracts, oracle, credit },
  };
  save("deployments/freighter-final2.json", d);
  save("deployments/freighter-final2-before.json", {
    borrowerDebtBalance: await tokenBalance(
      key("admin"),
      base.contracts.debt,
      borrower,
    ),
    supplierDebtBalance: await tokenBalance(
      key("admin"),
      base.contracts.debt,
      supplier,
    ),
  });
  save("frontend/public/freighter-final2.json", d);
  completed = true;
  if (externalAdmin)
    console.log(
      "External admin must sign supplier approval, publish Normal NAV, and accept NAV in the frontend before borrowing. No admin secrets were requested.",
    );
  console.log(
    "Prepared separate Freighter fixture; open /?fixture=freighter-final2. The default interactive deployment remains unchanged.",
  );
} finally {
  save(`deployments/evidence-freighter-setup-${Date.now()}.json`, {
    completed,
    actions: evidence,
  });
}
