import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, hash } from "@stellar/stellar-sdk";
import { handleApi } from "../hosting/lib/api.mjs";
import { Store } from "../hosting/lib/store.mjs";
import { localD1 } from "../backend/d1-local.mjs";
const business = Keypair.random(),
  approver = Keypair.random();
const m = {
  interfaceVersion: "blend-product-v1",
  network: "testnet",
  networkPassphrase: "Test SDF Network ; September 2015",
  productionEnabled: false,
  business: business.publicKey(),
  approver: approver.publicKey(),
  contracts: { controller: Keypair.random().publicKey() },
  rpcUrl: "https://example.invalid",
};
const setup = () => ({ DB: localD1(), APP_ORIGIN: "https://demo.example" });
async function req(env, path, body, token) {
  const method = body === undefined ? "GET" : "POST";
  const r = await handleApi(
    new Request("https://demo.example/api/treasury" + path, {
      method,
      headers: {
        origin: "https://demo.example",
        ...(token ? { cookie: token } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
    m,
  );
  return {
    status: r.status,
    body: await r.json(),
    cookie: r.headers.get("set-cookie")?.split(";")[0],
  };
}
async function login(env, key) {
  const c = await req(env, "/challenge", { address: key.publicKey() });
  const signature = Buffer.from(
    key.sign(
      hash(
        Buffer.concat([
          Buffer.from("Stellar Signed Message:\n"),
          Buffer.from(c.body.message),
        ]),
      ),
    ),
  ).toString("base64");
  const s = await req(env, "/login", { id: c.body.id, signature });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  return { cookie: s.cookie, id: c.body.id, signature };
}
test("private records require wallet login; wallet mapping is not institutional identity", async () => {
  const env = setup();
  assert.equal((await req(env, "/payments")).status, 401);
  assert.equal(
    (await req(env, "/challenge", { address: Keypair.random().publicKey() }))
      .status,
    403,
  );
  const s = await login(env, business);
  assert.equal(
    (await req(env, "/session", undefined, s.cookie)).body.role,
    "business",
  );
});
test("challenge replay and invalid signatures are rejected", async () => {
  const env = setup();
  const s = await login(env, approver);
  assert.equal(
    (await req(env, "/login", { id: s.id, signature: s.signature })).status,
    400,
  );
  const c = await req(env, "/challenge", { address: business.publicKey() });
  assert.equal(
    (
      await req(env, "/login", {
        id: c.body.id,
        signature: Buffer.from(approver.sign(Buffer.alloc(32))).toString(
          "base64",
        ),
      })
    ).status,
    400,
  );
});
test("only approver can attest suppliers and see audit records", async () => {
  const env = setup(),
    b = await login(env, business),
    a = await login(env, approver);
  const supplier = Keypair.random().publicKey();
  assert.equal(
    (
      await req(
        env,
        "/suppliers",
        { address: supplier, evidence: "Verified test supplier wallet" },
        b.cookie,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await req(
        env,
        "/suppliers",
        { address: supplier, evidence: "Verified test supplier wallet" },
        a.cookie,
      )
    ).status,
    201,
  );
  assert.equal(
    (await req(env, "/suppliers", undefined, b.cookie)).body.length,
    1,
  );
  assert.equal((await req(env, "/audit", undefined, b.cookie)).status, 400);
  assert.equal((await req(env, "/audit", undefined, a.cookie)).body.length, 1);
});
test("origin restrictions and logout preserve authorization boundaries", async () => {
  const env = setup(),
    a = await login(env, approver);
  const r = await handleApi(
    new Request("https://demo.example/api/treasury/suppliers", {
      method: "POST",
      headers: { origin: "https://evil.example", cookie: a.cookie },
      body: "{}",
    }),
    env,
    m,
  );
  assert.equal(r.status, 403);
  await req(env, "/logout", {}, a.cookie);
  assert.equal((await req(env, "/session", undefined, a.cookie)).status, 401);
});
test("deployment namespaces isolate payment records and durable leases", async () => {
  const db = localD1(),
    a = new Store(db, "a"),
    b = new Store(db, "b");
  await a.put("payment", "x", { amount: "100" });
  assert.equal(await b.get("payment", "x"), null);
  assert.equal(await a.lease("one"), true);
  assert.equal(await a.lease("two"), false);
  await a.release("two");
  assert.equal(await a.lease("three"), false);
  await a.release("one");
  assert.equal(await a.lease("four"), true);
});
test("incident resolution is explicit and never reactivates a route", async () => {
  const env = setup(),
    a = await login(env, approver);
  const store = new Store(
    env.DB,
    `${m.network}:${m.business}:${m.contracts.controller}`,
  );
  await store.put("incident", "burn", {
    status: "OPEN",
    lossAttribution: "UNDETERMINED",
  });
  const r = await req(
    env,
    "/incidents/resolve",
    { id: "burn", note: "Test fixture restoration reviewed" },
    a.cookie,
  );
  assert.equal(r.body.reactivated, false);
  assert.equal((await store.get("incident", "burn")).status, "RESOLVED");
});
test("maintenance accepts no caller-supplied targets, prices or envelopes", async () => {
  const r = await handleApi(
    new Request("https://demo.example/api/treasury/maintenance/tick", {
      method: "POST",
      body: '{"contract":"arbitrary"}',
    }),
    setup(),
    m,
  );
  assert.equal(r.status, 400);
});

// A fresh connection represents a Worker restart; pending intent must survive it.
test("restart preserves event cursor and unknown transaction intent without replacing it", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "blend-d1-"));
  const file = join(dir, "state.sqlite");
  const first = localD1(file),
    a = new Store(first, "scope");
  await a.put("cursor", "issuer", { cursor: "confirmed-cursor" });
  await a.put("service", "suspend", {
    hash: "unknown-hash",
    envelope: "signed-intent",
    submitted: true,
  });
  await a.lease("old-run");
  first.db.close();
  const second = localD1(file),
    b = new Store(second, "scope");
  assert.equal((await b.get("cursor", "issuer")).cursor, "confirmed-cursor");
  assert.equal((await b.get("service", "suspend")).hash, "unknown-hash");
  assert.equal((await b.get("service", "suspend")).submitted, true);
  assert.equal(await b.lease("duplicate-run"), false);
  second.db.close();
  rmSync(dir, { recursive: true });
});
test("incident checks include records beyond the first page", async () => {
  const store = new Store(localD1(), "many");
  for (let i = 0; i < 105; i++)
    await store.put("incident", String(i).padStart(3, "0"), {
      status: i === 104 ? "OPEN" : "RESOLVED",
    });
  assert((await store.all("incident")).some((i) => i.status === "OPEN"));
});

test("receipt reconciliation rejects altered amount, recipient, method and controller", async () => {
  const { S, specs, assertExactPaymentEnvelope } = await import(
    "../hosting/lib/chain.mjs"
  );
  const c = () =>
    S.StrKey.encodeContract(crypto.getRandomValues(new Uint8Array(32)));
  const manifest = { ...m, contracts: { controller: c() } };
  const p = {
    business: m.business,
    controller: manifest.contracts.controller,
    pool: c(),
    network: "01".repeat(32),
    recipient: approver.publicKey(),
    asset: c(),
    amount: "100",
    invoice: "02".repeat(32),
    version: 1,
    expires: "1234567890",
    nonce: "03".repeat(32),
  };
  const { paymentArgs } = await import("../hosting/lib/chain.mjs");
  const make = (
    payment = p,
    contract = manifest.contracts.controller,
    method = "pay",
  ) =>
    new S.TransactionBuilder(new S.Account(m.business, "1"), {
      fee: "100",
      networkPassphrase: m.networkPassphrase,
    })
      .addOperation(
        new S.Contract(contract).call(
          method,
          ...specs.treasury.funcArgsToScVals(method, {
            payment: paymentArgs(payment),
          }),
        ),
      )
      .setTimeout(60)
      .build();
  assert.doesNotThrow(() =>
    assertExactPaymentEnvelope(manifest, p, make().toXDR()),
  );
  for (const tx of [
    make({ ...p, amount: "101" }),
    make({ ...p, recipient: m.business }),
    make(p, c()),
    make(p, manifest.contracts.controller, "approve_payment"),
  ])
    assert.throws(
      () => assertExactPaymentEnvelope(manifest, p, tx.toXDR()),
      /exact controller payment/,
    );
  const fee = S.TransactionBuilder.buildFeeBumpTransaction(
    m.approver,
    "100",
    make(),
    m.networkPassphrase,
  );
  assert.doesNotThrow(() =>
    assertExactPaymentEnvelope(manifest, p, fee.toXDR()),
  );
});

test("archived service state refuses signing until explicit restoration", async () => {
  const { S, prepareService } = await import("../hosting/lib/chain.mjs");
  const guardian = Keypair.random();
  const manifest = {
    ...m,
    contracts: {
      controller: S.StrKey.encodeContract(
        crypto.getRandomValues(new Uint8Array(32)),
      ),
    },
  };
  const rpc = {
    getAccount: async () => new S.Account(guardian.publicKey(), "1"),
    simulateTransaction: async () => ({
      transactionData: {},
      restorePreamble: { transactionData: {} },
    }),
  };
  await assert.rejects(
    () =>
      prepareService(
        manifest,
        guardian,
        "treasury",
        "suspend_route",
        { actor: guardian.publicKey(), reason_ref: Buffer.alloc(32) },
        rpc,
      ),
    /restoration required/,
  );
});
test("an unseen service transaction is replaced only after its time bound", async () => {
  const { S } = await import("../hosting/lib/chain.mjs");
  const { settle } = await import("../hosting/lib/maintenance.mjs");
  const key = Keypair.random();
  const signed = (sequence) => {
    const tx = new S.TransactionBuilder(
      new S.Account(key.publicKey(), sequence),
      {
        fee: "100",
        networkPassphrase: m.networkPassphrase,
      },
    )
      .addOperation(S.Operation.bumpSequence({ bumpTo: "0" }))
      .setTimeout(180)
      .build();
    tx.sign(key);
    return { hash: tx.hash().toString("hex"), envelope: tx.toXDR() };
  };
  const first = signed("1");
  const store = new Store(localD1(), "settle");
  await store.put("service", "suspend", { ...first, submitted: true });
  const bound = Number(
    S.TransactionBuilder.fromXDR(first.envelope, m.networkPassphrase).timeBounds
      .maxTime,
  );
  let closeTime = bound;
  const sent = [];
  const rpc = {
    getTransaction: async () => ({
      status: "NOT_FOUND",
      latestLedgerCloseTime: closeTime,
    }),
    sendTransaction: async (tx) => {
      sent.push(tx.hash().toString("hex"));
      return { status: "PENDING" };
    },
  };
  const create = async () => signed("2");
  assert.equal(await settle(store, rpc, m, "suspend", create), "pending");
  assert.deepEqual(sent, []);
  closeTime = bound + 1;
  assert.equal(await settle(store, rpc, m, "suspend", create), "pending");
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0], first.hash);
  assert.equal(
    (await store.get("serviceReceipt", first.hash)).status,
    "expired",
  );
});
const eventCursor = (ledger) =>
  `${String(BigInt(ledger) << 32n).padStart(19, "0")}-0000000000`;
const eventManifest = {
  ...m,
  contracts: {
    ...m.contracts,
    collateral: Keypair.random().publicKey(),
    pool: Keypair.random().publicKey(),
  },
  monitorStartLedger: 150,
};
test("event scanning advances through ranges without events", async () => {
  const { scanIssuerEvents } = await import("../hosting/lib/maintenance.mjs");
  const store = new Store(localD1(), "events");
  const queries = [];
  const rpc = {
    getHealth: async () => ({ oldestLedger: 100 }),
    getEvents: async (q) => {
      queries.push(q);
      return {
        events: [],
        cursor: eventCursor(150 + 10000 * queries.length),
        latestLedger: 50000,
      };
    },
  };
  await scanIssuerEvents(eventManifest, store, rpc, null, {});
  await scanIssuerEvents(eventManifest, store, rpc, null, {});
  assert.equal(queries[0].startLedger, 150);
  assert.equal(queries[1].cursor, eventCursor(10150));
  assert.equal(
    (await store.get("cursor", "issuer")).cursor,
    eventCursor(20150),
  );
});
test("a cursor older than RPC retention opens one monitoring-gap incident", async () => {
  const { scanIssuerEvents } = await import("../hosting/lib/maintenance.mjs");
  const store = new Store(localD1(), "gap");
  await store.put("cursor", "issuer", { cursor: eventCursor(50) });
  const queries = [];
  const rpc = {
    getHealth: async () => ({ oldestLedger: 100 }),
    getEvents: async (q) => {
      queries.push(q);
      return { events: [], cursor: eventCursor(10112), latestLedger: 50000 };
    },
  };
  await scanIssuerEvents(eventManifest, store, rpc, null, {});
  await scanIssuerEvents(eventManifest, store, rpc, null, {});
  assert.equal(queries[0].startLedger, 112);
  assert.equal(queries[1].cursor, eventCursor(10112));
  const gaps = (await store.all("incident")).filter(
    (i) => i.kind === "MONITORING_GAP",
  );
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].status, "OPEN");
  assert.equal(gaps[0].lossAttribution, "UNDETERMINED");
});
test("a resolved condition incident does not hide a recurrence", async () => {
  const { recordConditionIncident } = await import(
    "../hosting/lib/maintenance.mjs"
  );
  const store = new Store(localD1(), "conditions");
  await recordConditionIncident(store, "CUSTODY_UNAUTHORIZED", null, {
    at: "t1",
  });
  await recordConditionIncident(store, "CUSTODY_UNAUTHORIZED", null, {
    at: "t2",
  });
  const [first, ...rest] = await store.all("incident");
  assert.equal(rest.length, 0);
  await store.put("incident", first.id, { ...first, status: "RESOLVED" });
  await recordConditionIncident(store, "CUSTODY_UNAUTHORIZED", null, {
    at: "t3",
  });
  const open = (await store.all("incident")).filter((i) => i.status === "OPEN");
  assert.deepEqual(
    open.map((i) => i.id),
    ["CUSTODY_UNAUTHORIZED:t3"],
  );
});
test("confirmation read outages preserve unknown status instead of inventing failure", async () => {
  const { waitForConfirmation } = await import("../lib/confirmation.mjs");
  let reads = 0;
  const r = await waitForConfirmation(
    "unknown",
    async () => {
      reads++;
      throw Error("RPC outage");
    },
    async () => {},
    3,
  );
  assert.deepEqual(r, { hash: "unknown", stage: "pending" });
  assert.equal(reads, 3);
});
