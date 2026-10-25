import { sqliteTable, text, integer, primaryKey } from "drizzle-orm/sqlite-core";
export const records = sqliteTable("records", { scope: text("scope").notNull(), kind: text("kind").notNull(), id: text("id").notNull(), value: text("value").notNull() }, t => [primaryKey({columns:[t.scope,t.kind,t.id]})]);
export const audit = sqliteTable("audit", { id: integer("id").primaryKey({autoIncrement:true}), scope: text("scope").notNull(), at: integer("at").notNull(), actor: text("actor").notNull(), action: text("action").notNull(), reference: text("reference").notNull() });
export const leases = sqliteTable("leases", { scope: text("scope").primaryKey(), owner: text("owner").notNull(), expires: integer("expires").notNull() });
