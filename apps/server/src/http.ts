/** Request-validation pieces every route module shares. */
import { z } from "zod";
import { LIMIT_MSG, MAX_BP, MAX_PT, MAX_QTY_MILLI } from "@jc/core";

export const Id = z.object({ id: z.uuid() });
export const int = z.number().int().safe();
/** Optional trimmed text with a length cap; null clears the field. */
export const opt = (max: number) => z.string().trim().max(max).nullable().optional();

/* The owner's input limits (S1): what a user types or sends, never totals or balances summed from rows. */
/** A quantity in thousandths: at most 100,000 units either way. Add .positive() / .nonnegative() as before. */
export const qtyIn = int.min(-MAX_QTY_MILLI, LIMIT_MSG.qty).max(MAX_QTY_MILLI, LIMIT_MSG.qty);
/** A price or amount in piasters: at most 10,000,000 EGP either way (opening balances may be negative). */
export const ptIn = int.min(-MAX_PT, LIMIT_MSG.pt).max(MAX_PT, LIMIT_MSG.pt);
/** A percent in basis points: 0 to 100%. */
export const bpIn = int.min(0, LIMIT_MSG.bp).max(MAX_BP, LIMIT_MSG.bp);

/** Postgres refuses the NUL character in text, which was a 500. A body, query or path holding one is a 422 instead. */
export function hasNul(x: unknown, depth = 0): boolean {
  if (typeof x === "string") return x.includes("\u0000");
  if (!x || typeof x !== "object" || depth > 20) return false;
  for (const [k, v] of Object.entries(x)) if (k.includes("\u0000") || hasNul(v, depth + 1)) return true;
  return false;
}
