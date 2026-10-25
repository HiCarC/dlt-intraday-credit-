export class Store {
  constructor(db, scope) {
    if (!db) throw Error("Persistent database unavailable");
    this.db = db;
    this.scope = scope;
  }
  async get(kind, id) {
    const r = await this.db
      .prepare("SELECT value FROM records WHERE scope=? AND kind=? AND id=?")
      .bind(this.scope, kind, id)
      .first();
    return r ? JSON.parse(r.value) : null;
  }
  async put(kind, id, value) {
    await this.db
      .prepare(
        "INSERT INTO records(scope,kind,id,value) VALUES(?,?,?,?) ON CONFLICT(scope,kind,id) DO UPDATE SET value=excluded.value",
      )
      .bind(this.scope, kind, id, JSON.stringify(value))
      .run();
  }
  async insert(kind, id, value) {
    const r = await this.db
      .prepare(
        "INSERT INTO records(scope,kind,id,value) VALUES(?,?,?,?) ON CONFLICT(scope,kind,id) DO NOTHING",
      )
      .bind(this.scope, kind, id, JSON.stringify(value))
      .run();
    return (r.meta?.changes ?? 0) > 0;
  }
  async remove(kind, id) {
    const r = await this.db
      .prepare("DELETE FROM records WHERE scope=? AND kind=? AND id=?")
      .bind(this.scope, kind, id)
      .run();
    return (r.meta?.changes ?? 0) > 0;
  }
  async all(kind) {
    const r = await this.db
      .prepare(
        "SELECT id,value FROM records WHERE scope=? AND kind=? ORDER BY id",
      )
      .bind(this.scope, kind)
      .all();
    return r.results.map((x) => ({ id: x.id, ...JSON.parse(x.value) }));
  }
  async audit(actor, action, reference) {
    await this.db
      .prepare(
        "INSERT INTO audit(scope,at,actor,action,reference) VALUES(?,?,?,?,?)",
      )
      .bind(this.scope, Date.now(), actor, action, reference)
      .run();
  }
  async history() {
    return (
      await this.db
        .prepare(
          "SELECT at,actor,action,reference FROM audit WHERE scope=? ORDER BY id DESC LIMIT 100",
        )
        .bind(this.scope)
        .all()
    ).results;
  }
  async lease(owner, seconds = 120) {
    const now = Date.now();
    const r = await this.db
      .prepare(
        "INSERT INTO leases(scope,owner,expires) VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE leases.expires<?",
      )
      .bind(this.scope, owner, now + seconds * 1000, now)
      .run();
    return (r.meta?.changes ?? 0) > 0;
  }
  async release(owner) {
    await this.db
      .prepare("DELETE FROM leases WHERE scope=? AND owner=?")
      .bind(this.scope, owner)
      .run();
  }
}
