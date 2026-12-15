import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema";

/** Works for both drivers and for transactions (PgTransaction extends PgDatabase). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

const CONNECT_TIMEOUT_MS = 5_000;

/**
 * The API's connections to PostgreSQL, with limits so a stalled database gives a quick error instead of hanging every
 * request: getting a connection (new, or a free one from the pool) gives up after 5 s, Postgres stops a statement after
 * 30 s, and ends a session left idle inside a transaction for 60 s. No client-side query timeout on purpose: drizzle
 * returns a transaction's connection to the pool without an error, so a connection whose query was abandoned
 * mid-transaction would be reused by the next request (and its writes would land in that open transaction).
 */
export function openPool(databaseUrl: string) {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: 30_000,
    idle_in_transaction_session_timeout: 60_000,
    keepAlive: true,
  });
  // A connection that dies while idle in the pool must not crash the API; the pool drops it and opens a new one.
  pool.on("error", (e) => console.error("database connection lost:", e.message));
  return pool;
}

/**
 * DATABASE_URL → real PostgreSQL (production, VPS). Otherwise PGlite: Postgres in WASM, in a folder
 * (`dataDir`) for local development or in memory for tests. Same SQL, same migrations.
 */
export async function openDb(opts: { databaseUrl?: string; dataDir?: string }): Promise<{ db: Db; close: () => Promise<void> }> {
  if (opts.databaseUrl) {
    // Migrations get their own connection with no statement limit, so a long data migration is never cut off on deploy.
    const once = new pg.Pool({ connectionString: opts.databaseUrl, connectionTimeoutMillis: CONNECT_TIMEOUT_MS, max: 1 });
    try { await migratePg(drizzlePg(once, { schema }), { migrationsFolder }); } finally { await once.end(); }
    const pool = openPool(opts.databaseUrl);
    const db = drizzlePg(pool, { schema });
    return { db: db as unknown as Db, close: () => pool.end() };
  }
  const client = new PGlite(opts.dataDir);
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close() };
}

export { schema };
