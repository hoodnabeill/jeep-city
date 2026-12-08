/** Phase K items 5-6: «خدمات» lines (a labor item flagged as a service) and «قطعة العميل» (customer-supplied part, price 0, no stock). */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cairoDay, egp, qty, uuidv7 } from "@jc/core";
import { stockMovements } from "../src/db/schema";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
type L = { id: string; name: string; category: string; unitPricePt: number; customerSupplied: boolean; variantId: string | null };
const linesOf = async (woId: string) => (await call("GET", `/work-orders/${woId}`, t.adminToken)).json().lines as L[];
const today = cairoDay();

describe("services and customer parts", () => {
  let wash: { itemId: string; variantId: string };
  beforeAll(async () => {
    wash = await makeItem(t.db, { code: "SV-1", name: "غسيل خارجي", type: "labor", pricePt: egp(250) });
    expect((await call("PATCH", `/items/${wash.itemId}`, t.adminToken, { isService: true })).statusCode).toBe(200);
  });

  it("a labor item flagged «خدمة» adds a service line; the flag never sticks to a non-labor item", async () => {
    expect((await call("GET", "/catalog?q=SV-1&kind=labor", t.adminToken)).json()).toMatchObject([{ code: "SV-1", isService: true }]);
    const wo = await makeWorkOrder(t.db, t.engineerId);
    expect((await call("POST", `/work-orders/${wo.id}/lines`, t.engineerToken, { variantId: wash.variantId, qtyMilli: qty(1) })).statusCode).toBe(201);
    expect(await linesOf(wo.id)).toMatchObject([{ name: "غسيل خارجي", category: "service", unitPricePt: egp(250) }]);

    const part = await makeItem(t.db, { code: "SV-P", name: "قطعة مش خدمة", type: "part", pricePt: egp(10) });
    await call("PATCH", `/items/${part.itemId}`, t.adminToken, { isService: true });
    expect((await call("GET", `/items/${part.itemId}`, t.adminToken)).json().isService).toBe(false);
    // Moving the service off labor clears the flag.
    const tmp = await makeItem(t.db, { code: "SV-T", name: "غسيل مؤقت", type: "labor", pricePt: egp(5) });
    await call("PATCH", `/items/${tmp.itemId}`, t.adminToken, { isService: true });
    await call("PATCH", `/items/${tmp.itemId}`, t.adminToken, { type: "material" });
    expect((await call("GET", `/items/${tmp.itemId}`, t.adminToken)).json().isService).toBe(false);
  });

  it("an engineer adds «قطعة العميل»: price 0, flagged, no item and no stock move; its price can never change", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const r = await call("POST", `/work-orders/${wo.id}/lines`, t.engineerToken, { customerSupplied: true, name: "طلمبة بنزين العميل", qtyMilli: qty(2), unitPricePt: egp(999) });
    expect(r.statusCode).toBe(201);
    const [line] = await linesOf(wo.id);
    expect(line).toMatchObject({ name: "طلمبة بنزين العميل", category: "part", unitPricePt: 0, customerSupplied: true, variantId: null });
    expect(await t.db.select().from(stockMovements).where(and(eq(stockMovements.refType, "doc_line"), eq(stockMovements.refId, line.id)))).toEqual([]);
    // A free part with a price still needs item.manage.
    expect((await call("POST", `/work-orders/${wo.id}/lines`, t.engineerToken, { category: "part", name: "قطعة بسعر", qtyMilli: qty(1), unitPricePt: egp(5) })).statusCode).toBe(403);

    expect((await call("PATCH", `/work-orders/${wo.id}/lines/${line.id}`, t.adminToken, { unitPricePt: egp(100) })).statusCode).toBe(422);
    expect((await call("PATCH", `/work-orders/${wo.id}/lines/${line.id}`, t.engineerToken, { qtyMilli: qty(3) })).statusCode).toBe(200);
    expect((await linesOf(wo.id))[0]).toMatchObject({ qtyMilli: qty(3), unitPricePt: 0 });
  });

  it("a statement totals services on their own (discount, VAT at the labor rate), keeps the customer part at 0 and refuses pricing it", async () => {
    const labor = await makeItem(t.db, { code: "SV-L", name: "تركيب طلمبة", type: "labor", pricePt: egp(500) });
    const spare = await makeItem(t.db, { code: "SV-S", name: "فلتر بنزين", type: "part", pricePt: egp(100) });
    await stockIn(t.db, spare.variantId, 2, egp(60));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    for (const v of [labor.variantId, wash.variantId, spare.variantId]) await call("POST", `/work-orders/${wo.id}/lines`, t.engineerToken, { variantId: v, qtyMilli: qty(1) });
    await call("POST", `/work-orders/${wo.id}/lines`, t.engineerToken, { customerSupplied: true, name: "طلمبة العميل", qtyMilli: qty(1) });
    expect((await call("PUT", "/settings/vat", t.adminToken, { value: { enabled: true, rateBp: { labor: 1400 } } })).statusCode).toBe(200);

    const st = await call("POST", "/statements", t.engineerToken, {
      id: uuidv7(), workOrderId: wo.id, discounts: { service: { mode: "amount", valuePt: egp(50) } },
      // 500 + 14% = 570, parts 100, services 250 − 50 = 200 + 14% = 228
      payments: [{ methodId: "cash", amountPt: egp(898) }],
    });
    expect(st.statusCode, st.body).toBe(201);
    const totals = st.json().totals;
    expect(totals).toMatchObject({ laborGrossPt: egp(500), partsGrossPt: egp(100), servicesGrossPt: egp(250), servicesNetPt: egp(200), amountDuePt: egp(898) });
    expect(totals.tax.service).toBe(egp(28));
    await call("PUT", "/settings/vat", t.adminToken, { value: { enabled: false, rateBp: {} } });

    const saved = (await call("GET", `/statements/${st.json().id}`, t.adminToken)).json();
    const cust = saved.lines.find((l: L) => l.customerSupplied);
    expect(cust).toMatchObject({ name: "طلمبة العميل", unitPricePt: 0, category: "part" });
    const edit = await call("PATCH", `/statements/${saved.id}`, t.adminToken, { expectedVersion: saved.version, reason: "تسعير قطعة العميل", lines: [{ id: cust.id, unitPricePt: egp(300) }] });
    expect(edit.statusCode).toBe(422);
    expect(edit.json().error.code).toBe("customer_part_price");

    // Reports: services have their own column and never count as parts.
    const q = `from=${today}&to=${today}`;
    const sales = (await call("GET", `/reports/sales?${q}`, t.adminToken)).json();
    expect(sales.columns.some((c: { key: string }) => c.key === "services")).toBe(true);
    expect(sales.totals.services).toBe(egp(200));
    expect(sales.totals.parts).toBe(egp(100));
    const top = (await call("GET", `/reports/top-items?${q}`, t.adminToken)).json().rows as { name: string }[];
    expect(top.map((r) => r.name)).toContain("فلتر بنزين");
    expect(top.map((r) => r.name)).not.toContain("غسيل خارجي");
    const daily = (await call("GET", `/reports/daily?${q}`, t.adminToken)).json().rows as { section: string; item: string; amount: number }[];
    expect(daily.find((r) => r.section === "المبيعات" && r.item === "الخدمات")?.amount).toBe(egp(200));
    const income = (await call("GET", `/reports/income?${q}`, t.adminToken)).json().rows as { section: string; item: string; amount: number }[];
    expect(income.find((r) => r.section === "الإيرادات" && r.item === "الخدمات")?.amount).toBe(egp(200));
  });
});
