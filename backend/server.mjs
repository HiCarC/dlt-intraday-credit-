import { createServer } from "node:http";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  chmodSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Store, digest, units } from "./store.mjs";
import { Xero } from "./xero.mjs";
import { reconcileReceipt } from "./receipts.mjs";
import { startMonitor } from "./monitor.mjs";
import { acceptWebhook, startWebhookWorker } from "./webhooks.mjs";
import * as S from "@stellar/stellar-sdk";
export function createApp({
  manifest,
  db = ".treasury-data/treasury.sqlite",
  origin = "http://127.0.0.1:5174",
  key,
  fetcher = fetch,
  webhookKey = process.env.XERO_WEBHOOK_KEY,
}) {
  if (
    manifest.network !== "testnet" ||
    manifest.productionEnabled !== false ||
    manifest.networkPassphrase !== S.Networks.TESTNET
  )
    throw new Error("Production admission is blocked");
  const roles = {
    [manifest.business]: "business",
    [manifest.approver]: "approver",
  };
  const store = new Store(db, origin, roles);
  const binding = {
    business: manifest.business,
    approver: manifest.approver,
    controller: manifest.contracts.controller,
    network: manifest.networkPassphrase,
  };
  const previous = store.get("meta", "binding");
  if (previous && JSON.stringify(previous) !== JSON.stringify(binding)) {
    store.close();
    throw new Error(
      "Private database belongs to a different business/controller",
    );
  }
  store.put("meta", "binding", binding);
  const xero = new Xero(store, key, process.env, fetcher);
  const cookie = (req) =>
    /treasury_session=([a-f0-9]{64})/.exec(req.headers.cookie ?? "")?.[1];
  const publicStatus = () => ({
    network: "testnet",
    productionEnabled: false,
    xero: xero.status(),
    controller: manifest.contracts.controller,
    business: manifest.business,
    approver: manifest.approver,
  });
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", "application/json");
    const send = (status, data) => {
      res.writeHead(status);
      res.end(JSON.stringify(data));
    };
    try {
      if (!/^((127\.0\.0\.1|localhost)(:\d+)?)$/.test(req.headers.host ?? ""))
        return send(403, { error: "Invalid Host" });
      const u = new URL(req.url, "http://127.0.0.1");
      const path = u.pathname.replace(/^\/api\/treasury/, "");
      if (
        req.method !== "GET" &&
        path !== "/xero/webhook" &&
        req.headers.origin !== origin
      )
        return send(403, { error: "Invalid Origin" });
      if (req.method === "GET" && path === "/status")
        return send(200, publicStatus());
      if (req.method === "GET" && path === "/xero/callback") {
        await xero.callback(
          u.searchParams.get("state") ?? "",
          u.searchParams.get("code") ?? "",
        );
        res.writeHead(303, { Location: origin + "/treasury.html" });
        return res.end();
      }
      let body = {};
      if (req.method === "POST") {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16384) return send(413, { error: "Request too large" });
          chunks.push(chunk);
        }
        const raw = Buffer.concat(chunks);
        if (path === "/xero/webhook") {
          if (!webhookKey)
            return send(503, {
              error: "Webhook signing key is not configured",
            });
          try {
            acceptWebhook(
              store,
              raw,
              req.headers["x-xero-signature"],
              webhookKey,
            );
          } catch {
            return send(401, { error: "Invalid webhook signature or payload" });
          }
          return send(200, { ok: true });
        }
        body = JSON.parse(raw.length ? raw.toString("utf8") : "{}");
      }
      if (req.method === "POST" && path === "/challenge")
        return send(200, store.challenge(body.address));
      if (req.method === "POST" && path === "/login") {
        const token = store.login(body.id, body.signature);
        res.setHeader(
          "Set-Cookie",
          `treasury_session=${token}; HttpOnly; SameSite=Strict; Path=/api/treasury; Max-Age=3600`,
        );
        return send(200, { ok: true });
      }
      const session = store.session(cookie(req));
      const approver = () => {
        if (session.role !== "approver")
          throw new Error("Approver role required");
      };
      if (path === "/monitor" && req.method === "GET")
        return send(
          200,
          store.get("monitor", "latest") ?? {
            available: false,
            lastSuccess: null,
          },
        );
      if (path === "/session" && req.method === "GET")
        return send(200, session);
      if (path === "/logout" && req.method === "POST") {
        store.remove("session", digest(cookie(req)));
        res.setHeader(
          "Set-Cookie",
          "treasury_session=; HttpOnly; SameSite=Strict; Path=/api/treasury; Max-Age=0",
        );
        return send(200, { ok: true });
      }
      if (path === "/suppliers" && req.method === "GET")
        return send(200, store.all("supplier"));
      if (path === "/suppliers" && req.method === "POST") {
        approver();
        if (
          !S.StrKey.isValidEd25519PublicKey(body.address) ||
          [manifest.business, manifest.approver].includes(body.address) ||
          typeof body.evidence !== "string" ||
          body.evidence.trim().length < 10
        )
          throw new Error(
            "Record supplier wallet and verification evidence (at least 10 characters)",
          );
        store.put("supplier", body.address, {
          address: body.address,
          evidence: body.evidence.slice(0, 2000),
          xeroContactId: body.xeroContactId ?? null,
          verifiedBy: session.address,
          verifiedAt: new Date().toISOString(),
          active: body.active !== false,
        });
        store.audit(session.address, "supplier_attested", body.address);
        return send(200, { ok: true });
      }
      if (path === "/xero/authorize" && req.method === "POST") {
        approver();
        return send(200, { url: xero.authorize(session.address) });
      }
      if (path === "/payments" && req.method === "GET")
        return send(
          200,
          store
            .all("payment")
            .sort((a, b) =>
              (a.history?.[0]?.at ?? "").localeCompare(
                b.history?.[0]?.at ?? "",
              ),
            ),
        );
      if (path === "/payments" && req.method === "POST") {
        const supplier = store.get("supplier", body.recipient);
        if (!supplier?.active)
          throw new Error("Supplier is not verified and active");
        if (
          ![manifest.contracts.usd, manifest.contracts.usdt].includes(
            body.asset,
          )
        )
          throw new Error("Unsupported debt asset");
        const amount = units(body.amount).toString();
        let bill = null;
        if (body.xeroInvoiceId) bill = await xero.bill(body.xeroInvoiceId);
        if (
          bill &&
          (!supplier.xeroContactId || bill.contact !== supplier.xeroContactId)
        )
          throw new Error(
            "Xero contact must match the independently verified supplier wallet record",
          );
        if (bill && bill.amount !== amount)
          throw new Error("Payment must match current bill amount due");
        const invoice = bill
          ? digest(`xero:${bill.tenant}:${bill.id}`)
          : randomBytes(32).toString("hex");
        if (store.get("payment", invoice))
          throw new Error(
            "Existing invoice payment: reconcile or explicitly revoke before preparing a revision",
          );
        const payment = {
          business: manifest.business,
          controller: manifest.contracts.controller,
          pool: manifest.contracts.pool,
          network: Buffer.from(
            S.hash(Buffer.from(manifest.networkPassphrase)),
          ).toString("hex"),
          recipient: body.recipient,
          asset: body.asset,
          amount,
          invoice,
          version: 1,
          expires: Math.floor(Date.now() / 1000) + 600,
          nonce: randomBytes(32).toString("hex"),
        };
        store.put("payment", invoice, {
          payment,
          bill,
          source: bill ? "xero-authorized-record" : "manual-unverified-payable",
          status: "awaiting_onchain_approval",
          createdBy: session.address,
          history: [{ at: new Date().toISOString(), status: "prepared" }],
        });
        store.audit(session.address, "payment_prepared", invoice);
        return send(201, { payment, bill });
      }
      if (path === "/payments/revalidate" && req.method === "POST") {
        const p = store.get("payment", body.invoice);
        if (!p) throw new Error("Payment not found");
        const supplier = store.get("supplier", p.payment.recipient);
        if (!supplier?.active)
          throw new Error(
            "Supplier authorization revoked; revoke onchain approval",
          );
        if (p.bill) {
          const latest = await xero.bill(p.bill.id);
          if (
            latest.contact !== supplier.xeroContactId ||
            latest.versionHash !== p.bill.versionHash
          )
            throw new Error(
              "Accounting record changed; revoke onchain approval before preparing a revision",
            );
        }
        return send(200, {
          valid: true,
          payment: p.payment,
          warning:
            "Onchain approval is binding until consumed, expired, or revoked. A later accounting change cannot automatically cancel it.",
        });
      }
      if (path === "/payments/receipt" && req.method === "POST") {
        const p = store.get("payment", body.invoice);
        if (!p || !/^([a-f0-9]{64})$/.test(body.hash))
          throw new Error("Invalid payment receipt");
        // A submitted hash is not proof of a payment. The UI/RPC reconciliation must
        // prove the exact controller invocation before any confirmed status is recorded.
        p.status = "submitted_unverified";
        p.history.push({
          at: new Date().toISOString(),
          hash: body.hash,
          status: p.status,
        });
        store.put("payment", body.invoice, p);
        store.audit(session.address, "payment_hash_submitted", body.hash);
        return send(202, { status: p.status });
      }
      if (path === "/payments/reconcile" && req.method === "POST") {
        const p = store.get("payment", body.invoice);
        if (!p || !/^([a-f0-9]{64})$/.test(body.hash))
          throw new Error("Invalid payment receipt");
        const action = body.action ?? "pay";
        if (!["pay", "approve_payment", "revoke_payment"].includes(action))
          throw new Error("Unsupported receipt action");
        const receipt = await reconcileReceipt(
          manifest,
          p.payment,
          body.hash,
          undefined,
          action,
        );
        p.status =
          action === "pay"
            ? receipt.status
            : action === "approve_payment"
              ? `approval_${receipt.status}`
              : `revocation_${receipt.status}`;
        p.history.push({ at: new Date().toISOString(), action, ...receipt });
        store.put("payment", body.invoice, p);
        store.audit(session.address, "payment_reconciled", body.hash);
        return send(200, receipt);
      }
      if (path === "/audit" && req.method === "GET") {
        approver();
        return send(
          200,
          store.db
            .prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 100")
            .all(),
        );
      }
      return send(404, { error: "Unknown endpoint" });
    } catch (error) {
      send(400, { error: error.message });
    }
  });
  return { server, store, xero };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const manifest = JSON.parse(
    readFileSync(
      process.env.TREASURY_MANIFEST ?? "deployments/treasury-testnet.json",
      "utf8",
    ),
  );
  mkdirSync(".treasury-data", { recursive: true, mode: 0o700 });
  chmodSync(".treasury-data", 0o700);
  const kp = ".treasury-data/token-encryption.key";
  if (!existsSync(kp)) writeFileSync(kp, randomBytes(32), { mode: 0o600 });
  chmodSync(kp, 0o600);
  const app = createApp({
    manifest,
    key: readFileSync(kp),
    db:
      process.env.TREASURY_DATABASE ??
      `.treasury-data/${manifest.contracts.controller}.sqlite`,
    origin: process.env.TREASURY_ORIGIN ?? "http://127.0.0.1:5174",
  });
  startMonitor(app.store, manifest);
  startWebhookWorker(app.store, app.xero);
  app.server.listen(
    Number(process.env.TREASURY_PORT ?? 8788),
    "127.0.0.1",
    () =>
      console.log(
        "Private treasury API listening on 127.0.0.1:8788; mainnet routes blocked",
      ),
  );
}
