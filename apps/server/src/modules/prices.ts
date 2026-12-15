/**
 * Old prices (phase L). A user with a limit N (users.price_history_limit; null = all, owners always all) sees the prices
 * of a car's N newest saved statements before today only. A statement with no car counts per customer, so every counter sale shares one.
 * A statement saved today always shows, so whoever closes a job can still print it and collect.
 * A user who cannot see bill prices at all (seesBillPrice: reception only) sees no statement amounts, today's included.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { cairoDay, priceHistoryLimit, seesBillPrice } from "@jc/core";
import type { Actor } from "../audit";
import type { Db } from "../db/client";
import { statements } from "../db/schema";

type StRow = { id: string; vehicleId: string | null; customerId: string; statementDate: string };

/** The ids among `rows` whose prices `actor` may not see. */
export async function hiddenStatements(db: Db, actor: Actor, rows: StRow[]): Promise<Set<string>> {
  if (!seesBillPrice(actor)) return new Set(rows.map((r) => r.id));
  const limit = priceHistoryLimit(actor);
  const today = cairoDay();
  const old = rows.filter((r) => r.statementDate !== today);
  if (limit === null || !old.length) return new Set();
  if (limit <= 0) return new Set(old.map((r) => r.id));
  const group = (r: { vehicleId: string | null; customerId: string }) => r.vehicleId ?? r.customerId;
  const groups = [...new Set(old.map(group))];
  // The newest N older (before today) final statements of each car (or customer, when there is no car); today's always show
  // and do not use up N.
  const ranked = (await db.execute(sql`
    select id from (
      select id, row_number() over (partition by coalesce(vehicle_id, customer_id) order by statement_date desc, created_at desc) as rn
      from statements where status = 'final' and statement_date <> ${today} and coalesce(vehicle_id, customer_id) in (${sql.join(groups.map((g) => sql`${g}::uuid`), sql`, `)})
    ) x where rn <= ${limit}`)) as unknown as { rows: { id: string }[] };
  const shown = new Set(ranked.rows.map((r) => r.id));
  return new Set(old.filter((r) => !shown.has(r.id)).map((r) => r.id));
}

/** One statement: true when its prices are hidden from `actor`. */
export async function statementHidden(db: Db, actor: Actor, statementId: string | null | undefined): Promise<boolean> {
  if (!statementId || (priceHistoryLimit(actor) === null && seesBillPrice(actor))) return false;
  const [st] = await db.select({ id: statements.id, vehicleId: statements.vehicleId, customerId: statements.customerId, statementDate: statements.statementDate })
    .from(statements).where(eq(statements.id, statementId));
  return !!st && (await hiddenStatements(db, actor, [st])).has(st.id);
}

/** Load the rows behind a list of statement ids, then hide; for lists that only carry ids. */
export async function hiddenByIds(db: Db, actor: Actor, ids: string[]): Promise<Set<string>> {
  if (!ids.length || (priceHistoryLimit(actor) === null && seesBillPrice(actor))) return new Set();
  const rows = await db.select({ id: statements.id, vehicleId: statements.vehicleId, customerId: statements.customerId, statementDate: statements.statementDate })
    .from(statements).where(and(inArray(statements.id, ids)));
  return hiddenStatements(db, actor, rows);
}
