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

// What core searchKey() drops once the digits are Western (the tashkeel range holds ٠-٩): tashkeel and tatweel,
// every space JavaScript's \s knows, and - _ . / (hyphen last).
const KEY_DROP = "[\u064B-\u0670\u0640\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff_./-]";
// What it maps first: one form per letter, Arabic-Indic and Persian digits to 0-9.
const KEY_FROM = "أإآٱةىؤئ" + "٠١٢٣٤٥٦٧٨٩" + "۰۱۲۳۴۵۶۷۸۹";
const KEY_TO = "ااااهيوي" + "0123456789" + "0123456789";

/**
 * core searchKey() in SQL, for typed text with no stored key column (a direct sale's buyer name). Keep it in step with
 * packages/core/src/normalize.ts: test/buyer-search.test.ts compares the two on every kind of text.
 */
export const searchKeySql = (col: AnyColumn | SQLWrapper) =>
  sql`lower(regexp_replace(translate(coalesce(${col}, ''), ${KEY_FROM}, ${KEY_TO}), ${KEY_DROP}, '', 'g'))`;

/** core lineValuePt() in SQL: qty (thousandths) × price (piasters), rounded half-up to the piaster per row (D-07). */
export const lineValueSql = (qtyMilli: AnyColumn | SQLWrapper, pricePt: AnyColumn | SQLWrapper) => sql`round(${qtyMilli}::numeric * ${pricePt} / 1000)`;
