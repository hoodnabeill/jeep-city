/** Small SQL helpers shared by the modules that write raw SQL (reports, staff, employees, ...). */
import { sql, type AnyColumn, type SQL, type SQLWrapper } from "drizzle-orm";
import type { Db } from "./client";

export type Row = Record<string, unknown>;

/** Run a raw query and return its rows (PGlite and node-postgres both answer { rows }). */
export async function rows<T = Row>(db: Db, q: SQL): Promise<T[]> {
  return ((await db.execute(q)) as unknown as { rows: T[] }).rows;
}

/** The shop day (Cairo) of a timestamp column or expression. A table alias column is written sql`e.spent_at`. */
export const cairoDate = (col: AnyColumn | SQLWrapper) => sql`(${col} at time zone 'Africa/Cairo')::date`;

/** True when the column's shop day is from..to (YYYY-MM-DD, both included). The dates go as parameters. */
export const cairoBetween = (col: AnyColumn | SQLWrapper, from: string, to: string) => sql`${cairoDate(col)} between ${from}::date and ${to}::date`;
