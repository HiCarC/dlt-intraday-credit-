import { DatabaseSync } from "node:sqlite";
export function localD1(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  db.exec(
    "CREATE TABLE IF NOT EXISTS records(scope TEXT NOT NULL,kind TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(scope,kind,id));CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,scope TEXT NOT NULL,at INTEGER NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,reference TEXT NOT NULL);CREATE TABLE IF NOT EXISTS leases(scope TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL);",
  );
  return {
    db,
    prepare(sql) {
      let values = [];
      const statement = db.prepare(sql);
      return {
        bind(...v) {
          values = v;
          return this;
        },
        async first() {
          return statement.get(...values) ?? null;
        },
        async all() {
          return { results: statement.all(...values) };
        },
        async run() {
          const r = statement.run(...values);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      };
    },
  };
}
