// Connector never manufactures an authorized accounting connection or bill.
import { seal, unseal, digest, units } from "./store.mjs";
import { randomBytes } from "node:crypto";
export class Xero {
  constructor(store, key, env = process.env, fetcher = fetch) {
    this.store = store;
    this.key = key;
    this.env = env;
    this.fetch = fetcher;
    this.refreshing = null;
  }
  configured() {
    return Boolean(
      this.env.XERO_CLIENT_ID &&
        this.env.XERO_CLIENT_SECRET &&
        this.env.XERO_REDIRECT_URI,
    );
  }
  status() {
    const c = this.store.get("xero", "connection");
    return {
      configured: this.configured(),
      connected: !!c,
      tenant: c?.tenant ?? null,
      verification:
        "An authorized payable record does not prove delivery or absence of fraud.",
    };
  }
  authorize(actor) {
    if (!this.configured())
      throw new Error("Xero credentials are not configured");
    const state = randomBytes(32).toString("hex");
    this.store.put("oauth", digest(state), {
      actor,
      expires: Date.now() + 300000,
    });
    const u = new URL("https://login.xero.com/identity/connect/authorize");
    for (const [k, v] of Object.entries({
      response_type: "code",
      client_id: this.env.XERO_CLIENT_ID,
      redirect_uri: this.env.XERO_REDIRECT_URI,
      scope: "accounting.invoices.read offline_access",
      state,
    }))
      u.searchParams.set(k, v);
    return u.toString();
  }
  async token(params) {
    const r = await this.fetch("https://identity.xero.com/connect/token", {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization:
          "Basic " +
          Buffer.from(
            `${this.env.XERO_CLIENT_ID}:${this.env.XERO_CLIENT_SECRET}`,
          ).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params),
    });
    if (!r.ok)
      throw new Error(
        `Xero token request failed (${r.status}); reconnect if authorization was revoked`,
      );
    const t = await r.json();
    if (!t.access_token || !t.refresh_token)
      throw new Error("Incomplete Xero token response");
    return { ...t, expires_at: Date.now() + Number(t.expires_in) * 1000 };
  }
  async callback(state, code) {
    const id = digest(state),
      s = this.store.get("oauth", id);
    if (!s || s.expires < Date.now()) throw new Error("Invalid OAuth state");
    this.store.remove("oauth", id);
    const t = await this.token({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.env.XERO_REDIRECT_URI,
    });
    const r = await this.fetch("https://api.xero.com/connections", {
      headers: { Authorization: `Bearer ${t.access_token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error("Unable to read authorized Xero tenants");
    const tenants = await r.json();
    if (tenants.length !== 1)
      throw new Error(
        "Authorize exactly one Xero organization for this single-business release",
      );
    this.store.put("xero", "connection", {
      tenant: tenants[0].tenantId,
      tokens: seal(t, this.key),
    });
    this.store.audit(s.actor, "xero_connected", tenants[0].tenantId);
  }
  async access() {
    const c = this.store.get("xero", "connection");
    if (!c) throw new Error("No authorized Xero account connection");
    let t = unseal(c.tokens, this.key);
    if (t.expires_at < Date.now() + 60000) {
      if (!this.refreshing)
        this.refreshing = this.token({
          grant_type: "refresh_token",
          refresh_token: t.refresh_token,
        })
          .then((next) => {
            this.store.put("xero", "connection", {
              ...c,
              tokens: seal(next, this.key),
            });
            return next;
          })
          .finally(() => {
            this.refreshing = null;
          });
      t = await this.refreshing;
    }
    return { tenant: c.tenant, token: t.access_token };
  }
  async bill(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id))
      throw new Error("Invalid Xero invoice ID");
    const c = await this.access();
    const r = await this.fetch(
      `https://api.xero.com/api.xro/2.0/Invoices/${encodeURIComponent(id)}`,
      {
        headers: {
          Authorization: `Bearer ${c.token}`,
          "xero-tenant-id": c.tenant,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!r.ok) throw new Error(`Xero bill read failed (${r.status})`);
    const j = await r.json(),
      b = j.Invoices?.[0];
    if (
      !b ||
      b.Type !== "ACCPAY" ||
      b.Status !== "AUTHORISED" ||
      b.CurrencyCode !== "USD"
    )
      throw new Error(
        "Only authorized USD accounts-payable bills are supported",
      );
    const amount = units(b.AmountDue).toString();
    const evidence = {
      tenant: c.tenant,
      id: b.InvoiceID,
      updated: b.UpdatedDateUTC,
      status: b.Status,
      currency: b.CurrencyCode,
      amount,
      contact: b.Contact?.ContactID,
    };
    return {
      ...evidence,
      versionHash: digest(JSON.stringify(evidence)),
      source: "xero-authorized-record",
      readAt: new Date().toISOString(),
    };
  }
}
