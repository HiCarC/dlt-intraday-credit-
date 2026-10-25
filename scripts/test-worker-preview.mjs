// Exercise the compiled Worker/D1 runtime. This uses local CLI keys, not native Freighter.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { S, save } from "./network.mjs";
const origin = process.env.WORKER_TEST_ORIGIN ?? "http://127.0.0.1:5181";
const m = JSON.parse(readFileSync("deployments/blend-product-testnet.json"));
const keys = JSON.parse(readFileSync(".demo-secrets/blend-product-keys.json"));
async function api(path, body, cookie) {
  const r = await fetch(origin + "/api/treasury" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin,
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: r.status,
    body: await r.json(),
    cookie: r.headers.get("set-cookie")?.split(";")[0],
  };
}
const status = await api("/status");
assert.equal(status.status, 200);
assert.equal(status.body.controller, m.contracts.controller);
assert.equal(status.body.network, "testnet");
assert.equal((await api("/payments")).status, 401);
for (const [role, label] of [
  ["borrower", "business"],
  ["admin", "approver"],
]) {
  const key = S.Keypair.fromSecret(keys[role]);
  const c = await api("/challenge", { address: key.publicKey() });
  assert.equal(c.status, 200);
  const signature = Buffer.from(
    key.sign(
      S.hash(
        Buffer.concat([
          Buffer.from("Stellar Signed Message:\n"),
          Buffer.from(c.body.message),
        ]),
      ),
    ),
  ).toString("base64");
  const session = await api("/login", { id: c.body.id, signature });
  assert.equal(session.status, 200, JSON.stringify(session.body));
  assert(session.cookie);
  assert.equal(
    (await api("/session", undefined, session.cookie)).body.role,
    label,
  );
  assert.equal((await api("/payments", undefined, session.cookie)).status, 200);
  assert.equal((await api("/login", { id: c.body.id, signature })).status, 400);
  assert.equal((await api("/logout", {}, session.cookie)).status, 200);
  assert.equal((await api("/payments", undefined, session.cookie)).status, 401);
}
const wrongOrigin = await fetch(origin + "/api/treasury/challenge", {
  method: "POST",
  headers: { origin: "https://invalid.example" },
  body: "{}",
});
assert.equal(wrongOrigin.status, 403);
save("evidence/blend-worker-preview.json", {
  passed: true,
  at: new Date().toISOString(),
  origin,
  scope: origin.startsWith("https:")
    ? "Actual HTTPS endpoint; CLI wallet signatures, not native Freighter"
    : "Local compiled Workers runtime with persistent D1; CLI wallet signatures, not public deployment or native Freighter",
  controller: m.contracts.controller,
  checks: [
    "Public testnet status and exact manifest match",
    "Private records reject anonymous access",
    "Business and approver signatures verify in Worker WebCrypto",
    "One-use challenges and logout enforced",
    "Cross-origin writes rejected",
  ],
});
console.log("Passed compiled Worker/D1 authentication checks");
