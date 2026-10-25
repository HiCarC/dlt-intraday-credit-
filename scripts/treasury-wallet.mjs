// Native Freighter fixture: public wallet identity only; no extension keys are read.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { S, server, deploy, sac, save, evidence, call } from "./network.mjs";
const mode = process.argv[2] ?? "setup";
const base = JSON.parse(readFileSync(process.env.TREASURY_MANIFEST ?? "deployments/blend-product-testnet.json"));
const secrets = JSON.parse(readFileSync(".demo-secrets/blend-product-keys.json"));
const keys = Object.fromEntries(
  Object.entries(secrets).map(([k, v]) => [k, S.Keypair.fromSecret(v)]),
);
const wallet =
  process.env.TREASURY_WALLET ??
  "GAKOUU3TK4VZQEOKAYCGLGXILNXS2TC43KC63CGFIZDJWPYBS2Y7KPTK";
let m;
if (mode === "setup") {
  const controller = await deploy(keys.admin, "treasury", {
    business: wallet,
    approver: base.approver,
    pool: base.contracts.pool,
    pool_hash: Buffer.from(base.wasm.pool, "hex"),
    collateral: base.contracts.collateral,
    debts: [base.contracts.usd, base.contracts.usdt],
    oracle: base.contracts.services,
    guardian: base.guardian,
  });
  m = {
    ...base,
    business: wallet,
    createdAt: new Date().toISOString(),
    contracts: { ...base.contracts, controller },
    fixture: "native-freighter",
    wasm: {
      ...base.wasm,
      controller: createHash("sha256")
        .update(
          readFileSync("target/wasm32v1-none/release/blend_treasury.wasm"),
        )
        .digest("hex"),
    },
  };
  await sac(keys.agent, m.contracts.collateral, "set_authorized", [
    S.nativeToScVal(controller, { type: "address" }),
    S.nativeToScVal(true, { type: "bool" }),
  ]);
  await call(keys.admin,controller,"approve_route",{expires_at:BigInt(Math.floor(Date.now()/1000)+604800),evidence_hash:S.hash(Buffer.from("Native borrower testnet fixture; no institutional identity claim"))},"treasury");
  m.monitorStartLedger=(await server.getLatestLedger()).sequence;
  save("deployments/treasury-wallet-testnet.json", m);
  save("frontend/public/treasury-wallet-deployment.json", m);
} else if (mode === "fund") {
  m = JSON.parse(readFileSync("deployments/treasury-wallet-testnet.json"));
  const r = await fetch(
    `https://horizon-testnet.stellar.org/accounts/${wallet}`,
  );
  const a = await r.json();
  for (const k of ["collateral", "usd", "usdt"])
    if (
      !a.balances.some(
        (b) =>
          b.asset_code === m.assets[k].code &&
          b.asset_issuer === m.assets[k].issuer,
      )
    )
      throw new Error(
        "First add the synthetic trustlines through Freighter in the treasury page",
      );
  await sac(keys.agent, m.contracts.collateral, "set_authorized", [
    S.nativeToScVal(wallet, { type: "address" }),
    S.nativeToScVal(true, { type: "bool" }),
  ]);
  for (const [k, issuer, amount] of [
    ["collateral", "agent", 2000n],
    ["usd", "usdIssuer", 1000n],
    ["usdt", "usdIssuer", 1000n],
  ])
    await sac(keys[issuer], m.contracts[k], "mint", [
      S.nativeToScVal(wallet, { type: "address" }),
      S.nativeToScVal(amount * 10000000n, { type: "i128" }),
    ]);
} else throw new Error("Use setup or fund");
save(`evidence/treasury-wallet-${mode}.json`, {
  at: new Date().toISOString(),
  scope:
    "CLI preparation for native Freighter test; these receipts do not prove extension signing.",
  wallet,
  controller: m.contracts.controller,
  receipts: evidence,
});
