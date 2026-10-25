import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import {
  randomBytes,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { Keypair, hash } from "@stellar/stellar-sdk";
export const digest = (s) => createHash("sha256").update(s).digest("hex");
export const messageHash = (s) =>
  hash(
    Buffer.concat([Buffer.from("Stellar Signed Message:\n"), Buffer.from(s)]),
  );
export class Store {
  constructor(path, origin, roles, clock = () => Date.now()) {
    this.origin = origin;
    this.roles = roles;
    this.clock = clock;
    if (path !== ":memory:") {
      mkdirSync(path.slice(0, path.lastIndexOf("/")), {
        recursive: true,
        mode: 0o700,
      });
    }
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS kv(kind TEXT,id TEXT,value TEXT,PRIMARY KEY(kind,id));
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,at INTEGER,actor TEXT,action TEXT,reference TEXT);`);
  }
  get(k, id) {
    const row = this.db
      .prepare("SELECT value FROM kv WHERE kind=? AND id=?")
      .get(k, id);
    return row ? JSON.parse(row.value) : null;
  }
  all(k) {
    return this.db
      .prepare("SELECT id,value FROM kv WHERE kind=?")
      .all(k)
      .map((r) => ({ id: r.id, ...JSON.parse(r.value) }));
  }
  put(k, id, value) {
    this.db
      .prepare(
        "INSERT INTO kv VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value",
      )
      .run(k, id, JSON.stringify(value));
  }
  remove(k, id) {
    this.db.prepare("DELETE FROM kv WHERE kind=? AND id=?").run(k, id);
  }
  audit(actor, action, ref) {
    this.db
      .prepare("INSERT INTO audit(at,actor,action,reference) VALUES(?,?,?,?)")
      .run(this.clock(), actor, action, ref);
  }
  challenge(address) {
    if (!this.roles[address])
      throw new Error("Wallet is not assigned to this business");
    const id = randomBytes(32).toString("hex"),
      expires = this.clock() + 180000;
    const message = `Treasury Credit login\nOrigin: ${this.origin}\nWallet: ${address}\nNetwork: Stellar testnet\nNonce: ${id}\nExpires: ${new Date(expires).toISOString()}\nThis login does not authorize a payment.`;
    this.put("challenge", id, { address, message, expires });
    return { id, message };
  }
  login(id, signature) {
    const c = this.get("challenge", id);
    if (!c || c.expires <= this.clock())
      throw new Error("Expired login challenge");
    const bytes = Buffer.from(signature, "base64");
    if (
      bytes.length !== 64 ||
      !Keypair.fromPublicKey(c.address).verify(messageHash(c.message), bytes)
    )
      throw new Error("Invalid wallet signature");
    this.remove("challenge", id);
    const token = randomBytes(32).toString("hex");
    this.put("session", digest(token), {
      address: c.address,
      role: this.roles[c.address],
      expires: this.clock() + 3600000,
    });
    this.audit(c.address, "login", id);
    return token;
  }
  session(token) {
    const s = token && this.get("session", digest(token));
    if (!s || s.expires <= this.clock())
      throw new Error("Authentication required");
    if (this.roles[s.address] !== s.role) throw new Error("Role revoked");
    return s;
  }
  close() {
    this.db.close();
  }
}
export function seal(value, key) {
  const iv = randomBytes(12),
    c = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
}
export function unseal(value, key) {
  const b = Buffer.from(value, "base64"),
    d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([d.update(b.subarray(28)), d.final()]).toString(),
  );
}
export function units(value) {
  const s = String(value);
  if (!/^\d+(\.\d{1,7})?$/.test(s))
    throw new Error("Amount must have at most seven decimals");
  const [i, f = ""] = s.split(".");
  const n = BigInt(i) * 10000000n + BigInt(f.padEnd(7, "0"));
  if (n <= 0n || n >= 2n ** 127n) throw new Error("Invalid amount");
  return n;
}
