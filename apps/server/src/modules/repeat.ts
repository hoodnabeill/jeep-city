/**
 * Safe replay (phase F). A write that carries its own id (made on the device once per form) is applied once: a repeat
 * of that id (a double tap, a lost response, a second push) answers what the first call answered and writes nothing.
 * The id is the primary key of a row the write already makes, so no migration was needed.
 */
import { eq } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Actor } from "../audit";
import type { Db } from "../db/client";
import { AppError } from "../errors";

type Owned = PgTable & { id: AnyPgColumn; createdBy: AnyPgColumn };

/** The stored row when `id` exists and this user made it; 409 foreign_id when another user did. */
export async function repeatOf<T extends Owned>(tx: Db, table: T, id: string | undefined, actor: Actor): Promise<T["$inferSelect"] | null> {
  if (!id) return null;
  const [row] = await tx.select().from(table as PgTable).where(eq(table.id, id)) as T["$inferSelect"][];
  if (!row) return null;
  if (row.createdBy !== actor.id) throw new AppError(409, "foreign_id", "رقم التغيير ده مستخدم لتغيير عمله مستخدم تاني.");
  actor.audited = true; // nothing new was written, so no activity row either
  return row;
}

/**
 * Run a replayable write in one transaction, the repeat check first (before any business rule). When two identical
 * requests race, the loser fails (23505 on the primary key, or a rule that now sees the winner's row, such as
 * «اتقبض قبل كده»); it then looks again outside its aborted transaction and answers as a repeat.
 */
export async function once<T extends Owned, R>(
  db: Db, actor: Actor, table: T, id: string | undefined,
  run: (tx: Db) => Promise<R>, answer: (row: T["$inferSelect"], tx: Db) => R | Promise<R>,
): Promise<{ repeat: boolean; body: R }> {
  try {
    return await db.transaction(async (tx) => {
      const prev = await repeatOf(tx, table, id, actor);
      return prev ? { repeat: true, body: await answer(prev, tx) } : { repeat: false, body: await run(tx) };
    });
  } catch (e) {
    if (!id || (e instanceof AppError && e.code === "foreign_id")) throw e;
    const prev = await repeatOf(db, table, id, actor);
    if (!prev) throw e;
    return { repeat: true, body: await answer(prev, db) };
  }
}
