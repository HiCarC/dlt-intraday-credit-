// Prepares exact synthetic payments using the CLI approver. Native signing is separate.
import { readFileSync } from "node:fs";
import { S, call, evidence, save } from "./network.mjs";
import { messageHash } from "../backend/store.mjs";
import { paymentArgs } from "../backend/receipts.mjs";
const m = JSON.parse(readFileSync("deployments/treasury-wallet-testnet.json")),
  key = S.Keypair.fromSecret(
    JSON.parse(readFileSync(".demo-secrets/keys.json")).admin,
  );
const origin = "http://127.0.0.1:5174",
  base = "http://127.0.0.1:8788/api/treasury";
let cookie = "";
async function post(path, body) {
  const r = await fetch(base + path, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify(body),
  });
  if (path === "/login")
    cookie = r.headers.get("set-cookie")?.split(";")[0] ?? "";
  const v = await r.json();
  if (!r.ok) throw new Error(v.error);
  return v;
}
const c = await post("/challenge", { address: key.publicKey() });
await post("/login", {
  id: c.id,
  signature: Buffer.from(key.sign(messageHash(c.message))).toString("base64"),
});
await post("/suppliers", {
  address: m.supplier,
  evidence:
    "Synthetic supplier wallet verified solely for this testnet fixture; no real business verification claimed",
});
const payments = [];
for (const asset of [m.contracts.usd, m.contracts.usdt]) {
  const { payment } = await post("/payments", {
    recipient: m.supplier,
    asset,
    amount: "100",
  });
  await call(
    key,
    m.contracts.controller,
    "approve_payment",
    { payment: paymentArgs(payment) },
    "treasury",
  );
  await post("/payments/reconcile", {
    invoice: payment.invoice,
    hash: evidence.at(-1).hash,
    action: "approve_payment",
  });
  payments.push(payment);
}
save("evidence/treasury-native-approvals.json", {
  at: new Date().toISOString(),
  scope: "CLI approver signatures, not native Freighter approval",
  controller: m.contracts.controller,
  business: m.business,
  payments,
  receipts: evidence,
});
console.log(
  "Prepared and approved exact native-wallet payment fixtures for both synthetic debt assets",
);
