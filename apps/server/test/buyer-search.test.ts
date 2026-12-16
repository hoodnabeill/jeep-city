/** H12: the direct-sale buyer search builds the same key as core searchKey, Arabic-Indic digits and every space included. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { egp, qty, searchKey, uuidv7 } from "@jc/core";
import { rows, searchKeySql } from "../src/db/sqlutil";
import { makeItem, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t?.close(); });
const call = (url: string, payload?: unknown) => t.app.inject({ method: payload ? "POST" : "GET", url, headers: t.as(t.adminToken), payload: payload as object });

describe("direct-sale buyer search", () => {
  it("finds a buyer saved with Arabic-Indic digits by Western or Arabic digits, in the log and the suggestions", async () => {
    const part = await makeItem(t.db, { code: "BS-1", name: "فلتر بنزين", type: "part", pricePt: egp(100) });
    await stockIn(t.db, part.variantId, 5, egp(50));
    const id = uuidv7();
    expect((await call("/direct-sales", { id, buyerName: "ورشة ٣٥\tالجيزة", lines: [{ variantId: part.variantId, qtyMilli: qty(1) }], payments: [{ methodId: "cash", amountPt: egp(100) }] })).statusCode).toBe(201);
    for (const q of ["ورشه35", "ورشة ٣٥", "35 الجيزه", "۳۵"]) {
      const log = (await call(`/direct-sales?q=${encodeURIComponent(q)}`)).json() as { id: string }[];
      expect(log.map((r) => r.id), q).toContain(id);
      const sug = (await call(`/direct-sales/buyers?q=${encodeURIComponent(q)}`)).json() as { name: string }[];
      expect(sug.map((r) => r.name), q).toContain("ورشة ٣٥\tالجيزة");
    }
  });

  it("matches core searchKey on every kind of text", async () => {
    const samples = ["أحمد", "إسلام آل", "مُحَمَّد", "مـحـمـود", "ورشة ٣٥", "۱۲۳ فارسي", "Jeep Grand-Cherokee", "a.b/c_d", "سطر\nجديد", "مسافة ثابتة", "مؤمن", "هيئة", "مصطفى", "ٱلوصل"];
    for (const s of samples) {
      const [r] = await rows<{ k: string }>(t.db, sql`select ${searchKeySql(sql`${s}::text`)} as k`);
      expect(r!.k, s).toBe(searchKey(s));
    }
  });
});
