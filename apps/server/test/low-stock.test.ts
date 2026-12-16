/**
 * H3: one low-stock rule for the list (/items/low-stock), the items filter (/items?low=1), the home count (/dashboard)
 * and the report. A live variant of a live, stock-tracked item with a minimum, at or under it. No cap at 500 items.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { qty, uuidv7 } from "@jc/core";
import { eq } from "drizzle-orm";
import { items, itemVariants } from "../src/db/schema";
import { makeItem, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t?.close(); });

describe("low stock", () => {
  it("is the same list, filter, count and report, past the first 500 items", async () => {
    // 520 items that sort before the low ones by code and are not low (no minimum).
    const fill = Array.from({ length: 520 }, (_, n) => ({ id: uuidv7(), code: `A${String(n).padStart(4, "0")}`, nameAr: `صنف ${n}`, nameKey: `صنف${n}`, type: "part" as const, unit: "قطعة" }));
    await t.db.insert(items).values(fill);
    await t.db.insert(itemVariants).values(fill.map((i) => ({ id: uuidv7(), itemId: i.id, grade: null, sellPricePt: 100, minQtyMilli: 0 })));

    const low = await makeItem(t.db, { code: "Z-LOW", name: "فلتر زيت ناقص", type: "part", pricePt: 100, minMilli: qty(5) }); // no stock row at all
    const archived = await makeItem(t.db, { code: "Z-OLD", name: "صنف مؤرشف", type: "part", pricePt: 100, minMilli: qty(5) });
    await t.db.update(items).set({ archivedAt: new Date() }).where(eq(items.id, archived.itemId));
    await makeItem(t.db, { code: "Z-UNTRACKED", name: "شغل يد", type: "part", pricePt: 100, minMilli: qty(5), trackStock: false });

    const h = { headers: t.as(t.adminToken) };
    const list = (await t.app.inject({ method: "GET", url: "/items/low-stock", ...h })).json() as { item: { code: string }; variant: { id: string } }[];
    expect(list.map((r) => r.item.code)).toEqual(["Z-LOW"]);
    expect(list[0]!.variant.id).toBe(low.variantId);

    const filtered = (await t.app.inject({ method: "GET", url: "/items?low=1", ...h })).json() as { code: string }[];
    expect(filtered.map((i) => i.code)).toEqual(["Z-LOW"]);

    const dash = (await t.app.inject({ method: "GET", url: "/dashboard", ...h })).json() as { lowStock: number };
    expect(dash.lowStock).toBe(1);

    const rep = (await t.app.inject({ method: "GET", url: "/reports/low-stock?from=2026-01-01&to=2026-01-01", ...h })).json() as { rows: { code: string }[] };
    expect(rep.rows.map((r) => r.code)).toEqual(["Z-LOW"]);
  });
});
