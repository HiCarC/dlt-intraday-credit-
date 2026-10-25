import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Keypair,
  Networks,
  TransactionBuilder,
  Account,
  Contract,
  contract,
} from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { Store, messageHash, seal, unseal, units } from "../backend/store.mjs";
import { Xero } from "../backend/xero.mjs";
import {
  paymentArgs,
  verifyPaymentEnvelope,
  reconcileReceipt,
} from "../backend/receipts.mjs";
import { createApp } from "../backend/server.mjs";
import { derivePosition } from "../lib/blend-view.mjs";
const A = Keypair.random(),
  B = Keypair.random();
const controller = "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD";
const manifest = {
  network: "testnet",
  productionEnabled: false,
  business: A.publicKey(),
  approver: B.publicKey(),
  networkPassphrase: Networks.TESTNET,
  rpcUrl: "https://soroban-testnet.stellar.org",
  contracts: {
    controller,
    pool: controller,
    usd: controller,
    usdt: controller,
  },
};
test("wallet challenge is role-bound, signed, expiring and single-use; sessions can be revoked", () => {
  let now = 1000;
  const s = new Store(
    ":memory:",
    "http://127.0.0.1:5174",
    { [A.publicKey()]: "business" },
    () => now,
  );
  assert.throws(() => s.challenge(B.publicKey()));
  const c = s.challenge(A.publicKey());
  assert.throws(() =>
    s.login(
      c.id,
      Buffer.from(B.sign(messageHash(c.message))).toString("base64"),
    ),
  );
  const token = s.login(
    c.id,
    Buffer.from(A.sign(messageHash(c.message))).toString("base64"),
  );
  assert.equal(s.session(token).role, "business");
  assert.throws(() =>
    s.login(
      c.id,
      Buffer.from(A.sign(messageHash(c.message))).toString("base64"),
    ),
  );
  now += 3600001;
  assert.throws(() => s.session(token));
  const stale = s.challenge(A.publicKey());
  now += 180001;
  assert.throws(() =>
    s.login(
      stale.id,
      Buffer.from(A.sign(messageHash(stale.message))).toString("base64"),
    ),
  );
  s.close();
});
test("private token encryption is authenticated and amounts are exact", () => {
  const key = Buffer.alloc(32, 1),
    v = seal({ refresh: "private" }, key);
  assert.equal(unseal(v, key).refresh, "private");
  assert.throws(() => unseal(v, Buffer.alloc(32, 2)));
  assert.equal(units("123.0000001"), 1230000001n);
  for (const n of ["0", "-1", "1.12345678", "1e10"])
    assert.throws(() => units(n));
});
test("Xero refuses fabricated connections and non-payable records; authorized bill is evidence only", async () => {
  const s = new Store(":memory:", "http://localhost", {}),
    key = Buffer.alloc(32);
  const x = new Xero(s, key, {});
  assert.equal(x.status().connected, false);
  assert.throws(() => x.authorize("actor"));
  await assert.rejects(x.bill("00000000-0000-0000-0000-000000000000"));
  s.put("xero", "connection", {
    tenant: "private-tenant",
    tokens: seal(
      {
        access_token: "private",
        refresh_token: "private",
        expires_at: Date.now() + 100000,
      },
      key,
    ),
  });
  let bill = {
    InvoiceID: "00000000-0000-0000-0000-000000000000",
    Type: "ACCPAY",
    Status: "AUTHORISED",
    CurrencyCode: "USD",
    AmountDue: 12.5,
    UpdatedDateUTC: "today",
    Contact: { ContactID: "supplier" },
  };
  const y = new Xero(
    s,
    key,
    {},
    async () => new Response(JSON.stringify({ Invoices: [bill] })),
  );
  assert.equal((await y.bill(bill.InvoiceID)).amount, "125000000");
  bill.Status = "VOIDED";
  await assert.rejects(y.bill(bill.InvoiceID));
  s.close();
});
test("Xero rotating refresh tokens are serialized across simultaneous bill reads", async () => {
  const s = new Store(":memory:", "http://localhost", {}),
    key = Buffer.alloc(32);
  s.put("xero", "connection", {
    tenant: "t",
    tokens: seal(
      { access_token: "old", refresh_token: "old", expires_at: 0 },
      key,
    ),
  });
  let calls = 0;
  const x = new Xero(
    s,
    key,
    { XERO_CLIENT_ID: "id", XERO_CLIENT_SECRET: "secret" },
    async () => {
      calls++;
      return new Response(
        JSON.stringify({
          access_token: "new",
          refresh_token: "rotated",
          expires_in: 3600,
        }),
      );
    },
  );
  await Promise.all([x.access(), x.access()]);
  assert.equal(calls, 1);
  assert.equal(
    unseal(s.get("xero", "connection").tokens, key).refresh_token,
    "rotated",
  );
  s.close();
});
test("receipt reconciliation requires exact controller, network and payment and keeps unknown status pending", async () => {
  const spec = new contract.Spec(
    JSON.parse(readFileSync("frontend/src/generated/treasury-spec.json")),
  );
  const p = {
    business: A.publicKey(),
    controller,
    pool: controller,
    network: "00".repeat(32),
    recipient: B.publicKey(),
    asset: controller,
    amount: "100",
    invoice: "01".repeat(32),
    version: 1,
    expires: 999999,
    nonce: "02".repeat(32),
  };
  const tx = new TransactionBuilder(new Account(A.publicKey(), "0"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      new Contract(controller).call(
        "pay",
        ...spec.funcArgsToScVals("pay", { payment: paymentArgs(p) }),
      ),
    )
    .setTimeout(60)
    .build();
  assert(verifyPaymentEnvelope(manifest, p, tx.toXDR()));
  assert(!verifyPaymentEnvelope(manifest, { ...p, amount: "101" }, tx.toXDR()));
  assert.equal(
    (
      await reconcileReceipt(manifest, p, "hash", {
        getTransaction: async () => ({ status: "NOT_FOUND" }),
      })
    ).status,
    "pending",
  );
  assert.equal(
    (
      await reconcileReceipt(manifest, p, "hash", {
        getTransaction: async () => ({
          status: "SUCCESS",
          envelopeXdr: tx.toXDR(),
          ledger: 123,
        }),
      })
    ).status,
    "confirmed",
  );
  await assert.rejects(
    reconcileReceipt(manifest, { ...p, amount: "101" }, "hash", {
      getTransaction: async () => ({
        status: "SUCCESS",
        envelopeXdr: tx.toXDR(),
      }),
    }),
  );
});
test("API blocks hostile origins, unassigned wallets and cross-role supplier changes", async () => {
  assert.throws(() =>
    createApp({
      manifest: { ...manifest, networkPassphrase: Networks.PUBLIC },
      db: ":memory:",
      key: Buffer.alloc(32),
    }),
  );
  const app = createApp({ manifest, db: ":memory:", key: Buffer.alloc(32) });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/treasury`;
  const post = (p, b, headers = {}) =>
    fetch(base + p, {
      method: "POST",
      headers: {
        Origin: "http://127.0.0.1:5174",
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(b),
    });
  try {
    assert.equal(
      (
        await post(
          "/challenge",
          { address: A.publicKey() },
          { Origin: "https://attacker.example" },
        )
      ).status,
      403,
    );
    assert.equal((await fetch(base + "/payments")).status, 400);
    const c = await (
      await post("/challenge", { address: A.publicKey() })
    ).json();
    const login = await post("/login", {
      id: c.id,
      signature: Buffer.from(A.sign(messageHash(c.message))).toString("base64"),
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    assert.equal(
      (
        await post(
          "/suppliers",
          {
            address: B.publicKey(),
            evidence: "does not authorize role change",
          },
          { Cookie: cookie },
        )
      ).status,
      400,
    );
    assert.equal(
      (await fetch(base + "/audit", { headers: { Cookie: cookie } })).status,
      400,
    );
  } finally {
    await new Promise((r) => app.server.close(r));
    app.store.close();
  }
});
test("credit display separates pool liquidity, encumbrance, oracle failure and accrued liabilities", () => {
  const R = 1000000000000n,
    F = 10000000n;
  const reserve = {
    config: {
      index: 0,
      decimals: 7,
      c_factor: 8000000,
      l_factor: 9000000,
      max_util: 9500000,
      enabled: true,
    },
    data: { b_rate: R, d_rate: R, b_supply: 1000n * F, d_supply: 0n },
  };
  const pos = { collateral: new Map([[0, 100n * F]]), liabilities: new Map() };
  const rows = [
    { reserve, price: { price: F, timestamp: 100n }, cash: 3n * F },
  ];
  const q = derivePosition(rows, pos, 100, 0, false);
  assert.equal(q.rows[0].indicativeAvailable, 3n * F);
  assert.equal(q.rows[0].col, 100n * F);
  assert.equal(
    derivePosition(rows, pos, 100000, 0, false).rows[0].indicativeAvailable,
    null,
  );
  assert.equal(
    derivePosition(rows, pos, 100, 4, false).rows[0].indicativeAvailable,
    null,
  );
  assert.equal(
    derivePosition(rows, pos, 100, 0, true).rows[0].indicativeAvailable,
    null,
  );
});
test("payment API binds exact network bytes and verified recipient without claiming invoice verification", async () => {
  const app = createApp({ manifest, db: ":memory:", key: Buffer.alloc(32) });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${app.server.address().port}/api/treasury`;
  let cookie = "";
  const post = (path, body) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        Origin: "http://127.0.0.1:5174",
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify(body),
    });
  try {
    const c = await (
      await post("/challenge", { address: B.publicKey() })
    ).json();
    const r = await post("/login", {
      id: c.id,
      signature: Buffer.from(B.sign(messageHash(c.message))).toString("base64"),
    });
    cookie = r.headers.get("set-cookie").split(";")[0];
    const supplier = Keypair.random().publicKey();
    assert.equal(
      (
        await post("/payments", {
          recipient: supplier,
          asset: controller,
          amount: "12.5",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await post("/suppliers", {
          address: supplier,
          evidence: "Synthetic supplier attestation for unit test only",
        })
      ).status,
      200,
    );
    const created = await post("/payments", {
      recipient: supplier,
      asset: controller,
      amount: "12.5",
    });
    assert.equal(created.status, 201);
    const p = (await created.json()).payment;
    assert.equal(p.network.length, 64);
    assert.match(p.network, /^[a-f0-9]{64}$/);
    assert.equal(p.controller, controller);
    assert.equal(p.business, A.publicKey());
    assert.equal(p.recipient, supplier);
    assert.equal(p.amount, "125000000");
    const records = await (
      await fetch(base + "/payments", { headers: { Cookie: cookie } })
    ).json();
    assert.equal(records[0].source, "manual-unverified-payable");
    assert.equal(records[0].status, "awaiting_onchain_approval");
  } finally {
    await new Promise((r) => app.server.close(r));
    app.store.close();
  }
});
test("Xero webhooks require HMAC and deduplicate deliveries", async () => {
  const { acceptWebhook } = await import("../backend/webhooks.mjs");
  const { createHmac } = await import("node:crypto");
  const s = new Store(":memory:", "http://localhost", {});
  const raw = JSON.stringify({
    events: [
      { eventCategory: "INVOICE", resourceId: "id", tenantId: "tenant" },
    ],
  });
  const key = "test-webhook-key",
    sig = createHmac("sha256", key).update(raw).digest("base64");
  assert.throws(() => acceptWebhook(s, raw, "bad", key));
  assert.throws(() => acceptWebhook(s, raw, sig, ""));
  const id = acceptWebhook(s, raw, sig, key);
  assert.equal(acceptWebhook(s, raw, sig, key), id);
  assert.equal(s.all("webhook").length, 1);
  s.close();
});
test("display accepts SDK entry arrays and mirrors the pinned Blend rate curve", async () => {
  const { indicativeApr } = await import("../lib/blend-view.mjs");
  const F = 10000000n,
    R = 1000000000000n,
    r = {
      config: {
        index: 0,
        decimals: 7,
        c_factor: 8000000,
        l_factor: 9000000,
        max_util: 9500000,
        util: 7500000,
        r_base: 100000,
        r_one: 400000,
        r_two: 2000000,
        r_three: 10000000,
        enabled: true,
      },
      data: {
        b_rate: R,
        d_rate: R,
        ir_mod: F,
        b_supply: 1000n * F,
        d_supply: 0n,
      },
    };
  assert.equal(indicativeApr(r), 100000n);
  r.data.d_supply = 950n * F;
  assert.equal(indicativeApr(r), 2500000n);
  r.data.d_supply = 1000n * F;
  assert.equal(indicativeApr(r), 12500000n);
  const view = derivePosition(
    [{ reserve: r, price: { price: F, timestamp: 100n }, cash: F }],
    { collateral: [[0, 10n * F]], liabilities: [] },
    100,
    0,
    false,
  );
  assert.equal(view.rows[0].col, 10n * F);
});
test("withdrawable estimate respects actual Blend health margin, minimum effective collateral and liquidity", () => {
  const F = 10000000n,
    R = 1000000000000n;
  const collateral = {
    key: "collateral",
    reserve: {
      config: {
        index: 0,
        decimals: 7,
        c_factor: 8000000,
        l_factor: 9000000,
        max_util: 9500000,
        enabled: true,
      },
      data: { b_rate: R, d_rate: R, b_supply: 1000n * F, d_supply: 0n },
    },
    price: { price: F, timestamp: 100n },
    cash: 100n * F,
  };
  const debt = {
    ...collateral,
    key: "usd",
    reserve: {
      ...collateral.reserve,
      config: { ...collateral.reserve.config, index: 1 },
    },
  };
  const positions = {
    collateral: [[0, 100n * F]],
    liabilities: [[1, 36n * F]],
  };
  const q = derivePosition([collateral, debt], positions, 100, 0, false, 7, 0n);
  assert.equal(q.rows[0].indicativeWithdrawable, 499995000n);
  assert.equal(
    derivePosition([collateral, debt], positions, 100, 0, false, 7, 60n * F)
      .rows[0].indicativeWithdrawable,
    25n * F,
  );
  collateral.cash = 3n * F;
  assert.equal(
    derivePosition([collateral, debt], positions, 100, 0, false).rows[0]
      .indicativeWithdrawable,
    3n * F,
  );
  assert.equal(
    derivePosition([collateral, debt], positions, 100000, 0, false).rows[0]
      .indicativeWithdrawable,
    null,
  );
});
test("Xero intent-to-receive returns 401 for invalid signatures, accepts exact raw bytes and sets no cookie", async () => {
  const { createHmac } = await import("node:crypto");
  const key = "fixture-webhook-key",
    app = createApp({
      manifest,
      db: ":memory:",
      key: Buffer.alloc(32),
      webhookKey: key,
    });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${app.server.address().port}/api/treasury/xero/webhook`;
  const raw = Buffer.from(
    JSON.stringify({
      events: [],
      entropy: "raw UTF-8 é",
      firstEventSequence: 0,
      lastEventSequence: 0,
    }),
  );
  try {
    const invalid = await fetch(url, {
      method: "POST",
      body: raw,
      headers: { "x-xero-signature": "bad" },
    });
    assert.equal(invalid.status, 401);
    const valid = await fetch(url, {
      method: "POST",
      body: raw,
      headers: {
        "x-xero-signature": createHmac("sha256", key)
          .update(raw)
          .digest("base64"),
      },
    });
    assert.equal(valid.status, 200);
    assert.equal(valid.headers.get("set-cookie"), null);
    assert.equal(app.store.all("webhook").length, 1);
  } finally {
    await new Promise((r) => app.server.close(r));
    app.store.close();
  }
});
