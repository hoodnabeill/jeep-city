/**
 * Every cash movement is written here, stamped by the database clock at the moment of the insert (clock_timestamp(),
 * not now(), which is the transaction's start). /cash/close locks cash_movements and reads the same clock, so a payment
 * that commits around a close is counted either in the closing session or in the next one, never in none.
 * A typed date (a back-dated advance, withdrawal or expense) stays on its own row for the reports; the drawer counts
 * the cash when it really left, like salaries.
 */
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { cashMovements } from "../db/schema";

export type CashRow = Omit<typeof cashMovements.$inferInsert, "movedAt">;

export const insertCash = (tx: Db, row: CashRow) => tx.insert(cashMovements).values({ ...row, movedAt: sql`clock_timestamp()` });

/** The database clock, the same one cash movements are stamped with. */
export async function dbNow(tx: Db): Promise<Date> {
  const r = (await tx.execute(sql`select clock_timestamp() as now`)) as unknown as { rows: { now: Date | string }[] };
  return new Date(r.rows[0].now);
}
