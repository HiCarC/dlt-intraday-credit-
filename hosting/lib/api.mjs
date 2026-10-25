import { Store } from "./store.mjs";
import {
  S,
  plain,
  assertManifest,
  snapshot,
  read,
  paymentArgs,
  receipt,
} from "./chain.mjs";
import { maintenance } from "./maintenance.mjs";
const encoder = new TextEncoder();
export async function digest(s) {
  return Buffer.from(
    await crypto.subtle.digest(
      "SHA-256",
      typeof s === "string" ? encoder.encode(s) : s,
    ),
  ).toString("hex");
}
const random = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const units = (v) => {
  if (!/^\d+(\.\d{1,7})?$/.test(String(v))) throw Error("Invalid amount");
  const [a, b = ""] = String(v).split(".");
  const n = BigInt(a) * 10000000n + BigInt(b.padEnd(7, "0"));
  if (n <= 0n || n >= 2n ** 127n) throw Error("Invalid amount");
  return n;
};
export async function handleApi(request, env, m) {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  const respond = (status, data) =>
    new Response(JSON.stringify(plain(data)), { status, headers });
  try {
    assertManifest(m);
    const url = new URL(request.url),
      path = url.pathname.replace(/^\/api\/treasury/, "");
    if (env.APP_ORIGIN && url.origin !== env.APP_ORIGIN)
      return respond(403, { error: "Invalid host" });
    const store = new Store(
      env.DB,
      `${m.network}:${m.business}:${m.contracts.controller}`,
    );
    // Permissionless keeper: fixed configured deployment, verified chain predicates, no supplied parameters.
    if (path === "/maintenance/tick" && request.method === "POST") {
      if ((await request.text()).trim() !== "")
        return respond(400, { error: "Maintenance accepts no body" });
      return respond(200, await maintenance(env, m, store));
    }
    if (
      request.method !== "GET" &&
      request.headers.get("origin") !== url.origin
    )
      return respond(403, { error: "Invalid origin" });
    if (Number(request.headers.get("content-length") ?? 0) > 16384)
      return respond(413, { error: "Request too large" });
    const rawBody = request.method === "POST" ? await request.text() : "";
    if (encoder.encode(rawBody).length > 16384)
      return respond(413, { error: "Request too large" });
    const body = rawBody ? JSON.parse(rawBody) : {};
    if (
      [
        "/challenge",
        "/login",
        "/logout",
        "/payments/revalidate",
        "/payments/receipt",
        "/payments/reconcile",
        "/routes/activation",
        "/incidents/resolve",
      ].includes(path) &&
      request.method !== "POST"
    )
      return respond(405, { error: "POST required" });
    if (path === "/status")
      return respond(200, {
        network: m.network,
        productionEnabled: false,
        controller: m.contracts.controller,
        business: m.business,
        approver: m.approver,
        xero: { configured: false, connected: false },
        monitor: await store.get("monitor", "latest"),
        maintenanceFailure: await store.get("maintenance", "failure"),
      });
    if (path === "/route-status") {
      const a = await read(m, "treasury", "admission_status");
      return respond(200, {
        admission: a,
        monitor: await store.get("monitor", "latest"),
      });
    }
    const roles = { [m.business]: "business", [m.approver]: "approver" };
    if (path === "/challenge") {
      if (!roles[body.address])
        return respond(403, {
          error: "Wallet is not assigned to this deployment",
        });
      const id = random(),
        expires = Date.now() + 180000,
        message = `Treasury Credit login\nOrigin: ${url.origin}\nWallet: ${body.address}\nNetwork: Stellar testnet\nNonce: ${id}\nExpires: ${new Date(expires).toISOString()}\nThis login does not authorize a payment.`;
      await store.put("challenge", id, {
        address: body.address,
        message,
        expires,
      });
      return respond(200, { id, message });
    }
    if (path === "/login") {
      const c = await store.get("challenge", body.id);
      if (!c || c.expires <= Date.now()) throw Error("Expired login challenge");
      const key = await crypto.subtle.importKey(
        "raw",
        S.StrKey.decodeEd25519PublicKey(c.address),
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      const hash = await crypto.subtle.digest(
        "SHA-256",
        Buffer.concat([
          Buffer.from("Stellar Signed Message:\n"),
          Buffer.from(c.message),
        ]),
      );
      if (
        !(await crypto.subtle.verify(
          "Ed25519",
          key,
          Buffer.from(body.signature, "base64"),
          hash,
        ))
      )
        throw Error("Invalid wallet signature");
      if (!(await store.remove("challenge", body.id)))
        throw Error("Login challenge already consumed");
      const token = random();
      await store.put("session", await digest(token), {
        address: c.address,
        role: roles[c.address],
        expires: Date.now() + 3600000,
      });
      headers["Set-Cookie"] =
        `treasury_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api/treasury; Max-Age=3600`;
      return respond(200, { address: c.address, role: roles[c.address] });
    }
    const token = /treasury_session=([a-f0-9]{64})/.exec(
      request.headers.get("cookie") ?? "",
    )?.[1];
    const session = token
      ? await store.get("session", await digest(token))
      : null;
    if (
      !session ||
      session.expires <= Date.now() ||
      roles[session.address] !== session.role
    )
      return respond(401, { error: "Wallet login required" });
    const approver = () => {
      if (session.role !== "approver") throw Error("Approver role required");
    };
    if (path === "/monitor")
      return respond(200, await store.get("monitor", "latest"));
    if (path === "/session") return respond(200, session);
    if (path === "/logout") {
      await store.remove("session", await digest(token));
      headers["Set-Cookie"] =
        "treasury_session=; HttpOnly; Secure; SameSite=Strict; Path=/api/treasury; Max-Age=0";
      return respond(200, { ok: true });
    }
    if (path === "/suppliers" && request.method === "GET")
      return respond(200, await store.all("supplier"));
    if (path === "/suppliers" && request.method === "POST") {
      approver();
      if (
        !S.StrKey.isValidEd25519PublicKey(body.address) ||
        [m.business, m.approver].includes(body.address) ||
        String(body.evidence ?? "").length < 10
      )
        throw Error("Supplier wallet and evidence note required");
      await store.put("supplier", body.address, {
        address: body.address,
        evidence: body.evidence,
        active: true,
        verifiedBy: session.address,
      });
      await store.audit(session.address, "supplier_attested", body.address);
      return respond(201, { ok: true });
    }
    if (path === "/payments" && request.method === "GET")
      return respond(200, await store.all("payment"));
    if (path === "/payments" && request.method === "POST") {
      if (![m.contracts.usd, m.contracts.usdt].includes(body.asset))
        throw Error("Unsupported debt asset");
      if (!(await store.get("supplier", body.recipient))?.active)
        throw Error("Supplier not attested");
      const a = await read(m, "treasury", "admission_status");
      if (
        !a.active ||
        BigInt(a.expires_at) <= BigInt(Math.floor(Date.now() / 1000))
      )
        throw Error("Route not admitted or expired");
      const invoice = await digest(`manual:${String(body.reference ?? "")}`);
      if (!String(body.reference ?? "").trim())
        throw Error("Invoice reference required");
      if (await store.get("payment", invoice))
        throw Error("Invoice already prepared");
      const p = {
        business: m.business,
        controller: m.contracts.controller,
        pool: m.contracts.pool,
        network: Buffer.from(S.hash(Buffer.from(m.networkPassphrase))).toString(
          "hex",
        ),
        recipient: body.recipient,
        asset: body.asset,
        amount: String(units(body.amount)),
        invoice,
        version: 1,
        expires: String(Math.floor(Date.now() / 1000) + 600),
        nonce: random(),
      };
      if (
        !(await store.insert("payment", invoice, {
          id: invoice,
          payment: p,
          status: "prepared",
          source: "manual-unverified-payable",
          history: [],
          createdBy: session.address,
        }))
      )
        throw Error("Invoice already prepared");
      await store.audit(session.address, "payment_prepared", invoice);
      return respond(201, { payment: p });
    }
    if (path === "/payments/revalidate") {
      const p = await store.get("payment", body.invoice);
      if (!p || !(await store.get("supplier", p.payment.recipient))?.active)
        throw Error("Unknown payment or inactive supplier");
      if (BigInt(p.payment.expires) <= BigInt(Math.floor(Date.now() / 1000)))
        throw Error("Payment expired");
      const a = await read(m, "treasury", "admission_status");
      if (
        !a.active ||
        BigInt(a.expires_at) <= BigInt(Math.floor(Date.now() / 1000))
      )
        throw Error("Route unavailable");
      return respond(200, { payment: p.payment });
    }
    if (path === "/payments/receipt" || path === "/payments/reconcile") {
      if (!/^[a-f0-9]{64}$/.test(body.hash ?? ""))
        throw Error("Invalid transaction hash");
      const p = await store.get("payment", body.invoice);
      if (!p) throw Error("Unknown payment");
      if (path.endsWith("/receipt")) {
        p.hash = body.hash;
        p.status = "pending";
        await store.put("payment", body.invoice, p);
        return respond(200, { status: "pending" });
      }
      const action = body.action ?? "pay";
      if (!["pay", "approve_payment", "revoke_payment"].includes(action))
        throw Error("Invalid action");
      const r = await receipt(m, p.payment, body.hash, action);
      p.status = action === "pay" ? r.status : `${action}_${r.status}`;
      p.hash = body.hash;
      p.history.push({ action, ...r });
      await store.put("payment", body.invoice, p);
      await store.audit(session.address, "receipt_reconciled", body.hash);
      return respond(200, r);
    }
    if (path === "/routes" && request.method === "GET") {
      let route = await store.get("route", "selected");
      const a = await read(m, "treasury", "admission_status");
      const state = a.active
        ? BigInt(a.expires_at) > BigInt(Math.floor(Date.now() / 1000))
          ? "APPROVED_TESTNET"
          : "EXPIRED"
        : BigInt(a.expires_at) > 0n
          ? "SUSPENDED"
          : route?.state === "EVIDENCE_PENDING"
            ? "EVIDENCE_PENDING"
            : "DRAFT";
      return respond(200, [
        {
          ...route,
          id: "selected",
          state,
          admission: a,
          network: m.network,
          originalIssuers: m.assets,
          collateralSac: m.contracts.collateral,
          approver: m.approver,
          expiresAt: a.expires_at,
          evidenceReference: route?.evidence ?? a.evidence_hash,
          pool: m.contracts.pool,
          poolCode: m.wasm.pool,
          oracle: m.contracts.services,
          controller: m.contracts.controller,
          debtAssets: [m.contracts.usd, m.contracts.usdt],
        },
      ]);
    }
    if (path === "/routes" && request.method === "POST") {
      approver();
      if (
        !["DRAFT", "EVIDENCE_PENDING"].includes(body.state) ||
        String(body.evidence ?? "").length < 10
      )
        throw Error("Evidence and draft/pending state required");
      await store.put("route", "selected", {
        state: body.state,
        evidence: body.evidence,
        evidenceOwner: session.address,
      });
      return respond(200, { ok: true });
    }
    if (path === "/routes/activation") {
      approver();
      if ((await store.all("incident")).some((i) => i.status !== "RESOLVED"))
        throw Error("Resolve open incidents before reactivation");
      const observed = await snapshot(m);
      if (
        !observed.pinsMatch ||
        !observed.agentMatches ||
        !observed.poolAuthorized ||
        !observed.controllerAuthorized
      )
        throw Error("Route dependencies or issuer permissions do not match");
      const record = await store.get("route", "selected");
      if (!record?.evidence) throw Error("Record route evidence first");
      const expires_at = String(Math.floor(Date.now() / 1000) + 7 * 86400),
        evidence_hash = await digest(
          JSON.stringify({ manifest: m, record, observed }),
        );
      await store.put("route", "selected", {
        ...record,
        proposedExpiry: expires_at,
        evidenceHash: evidence_hash,
      });
      return respond(200, { expires_at, evidence_hash });
    }
    if (path === "/incidents" && request.method === "GET")
      return respond(200, await store.all("incident"));
    if (path === "/incidents/resolve") {
      approver();
      const incident = await store.get("incident", body.id);
      if (!incident || String(body.note ?? "").length < 10)
        throw Error("Incident and resolution note required");
      await store.put("incident", body.id, {
        ...incident,
        status: "RESOLVED",
        resolvedBy: session.address,
        resolutionNote: body.note,
        resolvedAt: new Date().toISOString(),
      });
      await store.audit(session.address, "incident_resolved", body.id);
      return respond(200, { ok: true, reactivated: false });
    }
    if (path === "/audit") {
      approver();
      return respond(200, await store.history());
    }
    return respond(404, { error: "Not found" });
  } catch (e) {
    return respond(400, { error: String(e.message) });
  }
}
