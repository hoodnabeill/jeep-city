/** H20: «قيمة المخزون» and «الأصناف الراكدة» value each stock row half-up to the piaster, like core lineValuePt (D-07). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lineValuePt, qty } from "@jc/core";
import { makeItem, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t?.close(); });
const report = async (id: string) => (await t.app.inject({ method: "GET", url: `/reports/${id}?from=2026-01-01&to=2026-01-01`, headers: t.as(t.adminToken) })).json();

describe("stock valuation rounding", () => {
  it("rounds 1.5 × 3.33 = 4.995 up to 5.00 instead of cutting it to 4.99", async () => {
    // Cost 333 pt and selling price 101 pt on 1.5 units: 499.5 and 151.5 piasters.
    const a = await makeItem(t.db, { code: "RV-1", name: "صنف تقريب أول", type: "part", pricePt: 101 });
    const b = await makeItem(t.db, { code: "RV-2", name: "صنف تقريب تاني", type: "part", pricePt: 101 });
    await stockIn(t.db, a.variantId, 1.5, 333);
    await stockIn(t.db, b.variantId, 1.5, 333);
    expect(lineValuePt(qty(1.5), 333)).toBe(500);

    const sv = await report("stock-value");
    const row = sv.rows.find((r: { code: string }) => r.code === "RV-1");
    expect(row).toMatchObject({ value: 500, sellValue: lineValuePt(qty(1.5), 101) });
    expect(sv.totals).toMatchObject({ value: 1000, sellValue: 304 });

    const slow = await report("slow-movers");
    expect(slow.rows.find((r: { code: string }) => r.code === "RV-2")).toMatchObject({ value: 500 });
    expect(slow.totals.value).toBe(1000);
  });
});
