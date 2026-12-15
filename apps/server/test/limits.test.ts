/**
 * S1: the approved input limits (100,000 units, 10,000,000 EGP, 100%) and the crash guard. Every input at its maximum on
 * the most lines a document allows gives 2xx or a 422 with a clear Arabic message, never a 500; a NUL character is a 422.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_BP, MAX_PT, MAX_QTY_MILLI, qty, uuidv7 } from "@jc/core";
import { eq } from "drizzle-orm";
import { expenseCategories, stockLevels } from "../src/db/schema";
import { makeItem, makeWorkOrder, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });

/** 2xx, or a 422 with an Arabic message: never a 500. */
function okOr422(r: { statusCode: number; json: () => any }) {
  expect(r.statusCode, JSON.stringify(r.json())).not.toBeGreaterThanOrEqual(500);
  if (r.statusCode >= 300) {
    expect(r.statusCode).toBe(422);
    expect(r.json().error.message).toMatch(/[؀-ۿ]/);
  }
}
const maxLabor = { category: "labor", name: "مصنعية كبيرة", qtyMilli: MAX_QTY_MILLI, unitPricePt: MAX_PT };

describe("input limits on work-order lines", () => {
  it("accepts a line at the limits and refuses one past them with a clear message", async () => {
    const wo = await makeWorkOrder(t.db, t.adminId);
    expect((await call("POST", `/work-orders/${wo.id}/lines`, maxLabor)).statusCode).toBe(201);
    const q = await call("POST", `/work-orders/${wo.id}/lines`, { ...maxLabor, qtyMilli: MAX_QTY_MILLI + 1 });
    expect(q.statusCode).toBe(422);
    expect(JSON.stringify(q.json().error.details)).toContain("100,000");
    const p = await call("POST", `/work-orders/${wo.id}/lines`, { ...maxLabor, unitPricePt: MAX_PT + 1 });
    expect(p.statusCode).toBe(422);
    expect(JSON.stringify(p.json().error.details)).toContain("10,000,000");
    const line = (await call("POST", `/work-orders/${wo.id}/lines`, { ...maxLabor, qtyMilli: 1000 })).json().lineId;
    expect((await call("PATCH", `/work-orders/${wo.id}/lines/${line}`, { qtyMilli: 6_221_234_567_890_000 })).statusCode).toBe(422);
    expect((await call("PATCH", `/work-orders/${wo.id}/lines/${line}`, { unitPricePt: MAX_PT + 1 })).statusCode).toBe(422);
  });

  it("a job stacked with max lines past 2^53 is refused at invoicing with a clear 422, and still opens", async () => {
    const wo = await makeWorkOrder(t.db, t.adminId);
    for (let i = 0; i < 100; i++) expect((await call("POST", `/work-orders/${wo.id}/lines`, maxLabor)).statusCode).toBe(201);
    expect((await call("GET", `/work-orders/${wo.id}`)).statusCode).toBe(200);
    const r = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, discounts: { labor: { mode: "percent", valueBp: MAX_BP } }, payments: [] });
    okOr422(r);
    // A 100% discount makes the amount due 0, but the gross is still past what can be stored exactly.
    expect(r.json().error).toMatchObject({ code: "total_too_big", message: "إجمالي البيان أكبر من المسموح." });
    const r2 = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, discounts: { labor: { mode: "percent", valueBp: 5000 } }, payments: [{ methodId: "cash", amountPt: MAX_PT }] });
    okOr422(r2);
  });

  it("a percent discount past 100% is refused", async () => {
    const wo = await makeWorkOrder(t.db, t.adminId);
    await call("POST", `/work-orders/${wo.id}/lines`, { ...maxLabor, qtyMilli: 1000, unitPricePt: 10_000 });
    const r = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, discounts: { labor: { mode: "percent", valueBp: MAX_BP + 1 } }, payments: [] });
    expect(r.statusCode).toBe(422);
  });
});

describe("the biggest documents never give a 500", () => {
  it("direct sale: 50 lines at the limits", async () => {
    const lines = Array.from({ length: 50 }, () => ({ name: "بند حر", category: "part", qtyMilli: MAX_QTY_MILLI, unitPricePt: MAX_PT }));
    okOr422(await call("POST", "/direct-sales", { id: uuidv7(), buyerName: "زبون", lines, payments: Array.from({ length: 10 }, () => ({ methodId: "cash", amountPt: MAX_PT })) }));
    const over = await call("POST", "/direct-sales", { id: uuidv7(), buyerName: "زبون", lines: [{ ...lines[0], qtyMilli: MAX_QTY_MILLI + 1 }], payments: [] });
    expect(over.statusCode).toBe(422);
  });

  it("statement edit: 200 new lines at the limits", async () => {
    const labor = await makeItem(t.db, { code: "S1-L", name: "مصنعية", type: "labor", pricePt: 10_000 });
    const wo = await makeWorkOrder(t.db, t.adminId);
    await call("POST", `/work-orders/${wo.id}/lines`, { variantId: labor.variantId, qtyMilli: qty(1) });
    const st = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, payments: [{ methodId: "cash", amountPt: 10_000 }] });
    expect(st.statusCode).toBe(201);
    const lines = Array.from({ length: 200 }, () => ({ variantId: labor.variantId, qtyMilli: MAX_QTY_MILLI, unitPricePt: MAX_PT }));
    const r = await call("PATCH", `/statements/${st.json().id}`, { expectedVersion: 1, reason: "تجربة الحدود", lines });
    okOr422(r);
    expect(r.json().error.code).toBe("total_too_big");
  });

  it("purchase: 200 lines at the limits, then a stock average past 2^53", async () => {
    const part = await makeItem(t.db, { code: "S1-P", name: "قطعة كبيرة", type: "part", pricePt: 10_000 });
    const supplierId = (await call("POST", "/suppliers", { name: "مورد الحدود" })).json().id;
    const line = { variantId: part.variantId, qtyMilli: MAX_QTY_MILLI, unitCostPt: MAX_PT };
    const big = await call("POST", "/purchases", { id: uuidv7(), supplierId, purchaseDate: "2026-12-15", payment: "credit", lines: Array.from({ length: 200 }, () => line) });
    okOr422(big);
    expect(big.json().error).toMatchObject({ code: "total_too_big", message: "إجمالي الفاتورة أكبر من المسموح." });
    // Two buys at the limits: the average cost is quantity × cost past 2^53 (was a 500).
    for (let i = 0; i < 2; i++) {
      const r = await call("POST", "/purchases", { id: uuidv7(), supplierId, purchaseDate: "2026-12-15", payment: "credit", lines: [line] });
      okOr422(r);
      expect(r.statusCode).toBe(201);
    }
    const ret = await call("POST", "/purchase-returns", { id: uuidv7(), supplierId, purchaseDate: "2026-12-15", refund: "credit", reason: "تجربة", lines: Array.from({ length: 200 }, () => line) });
    okOr422(ret);
    expect((await call("POST", "/purchases", { id: uuidv7(), supplierId, purchaseDate: "2026-12-15", payment: "credit", lines: [{ ...line, unitCostPt: MAX_PT + 1 }] })).statusCode).toBe(422);
  });

  it("money typed anywhere is at most 10,000,000 EGP", async () => {
    const [cat] = await t.db.select().from(expenseCategories).limit(1);
    const e = await call("POST", "/expenses", { categoryId: cat.id, amountPt: Number.MAX_SAFE_INTEGER, fromCash: false });
    expect(e.statusCode).toBe(422);
    okOr422(await call("POST", "/expenses", { categoryId: cat.id, amountPt: MAX_PT, fromCash: false }));
    expect((await call("POST", "/customers", { name: "رصيد كبير", openingBalancePt: -MAX_PT - 1 })).statusCode).toBe(422);
    expect((await call("POST", "/customers", { name: "رصيد سالب", openingBalancePt: -MAX_PT })).statusCode).toBe(201);
    const part = await makeItem(t.db, { code: "S1-A", name: "قطعة تسوية", type: "part", pricePt: 100 });
    expect((await call("POST", "/stock/adjust", { variantId: part.variantId, qtyMilli: -(MAX_QTY_MILLI + 1), reason: "تجربة" })).statusCode).toBe(422);
  });
});

describe("a NUL character in text", () => {
  it("is a 422 with a clear message, not a server error", async () => {
    const [cat] = await t.db.select().from(expenseCategories).limit(1);
    const r = await call("POST", "/expenses", { categoryId: cat.id, amountPt: 1000, paidBy: "محمد\u0000", fromCash: false });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe("bad_text");
    const q = await call("GET", "/customers?q=" + encodeURIComponent("خالد\u0000"));
    expect(q.statusCode).toBe(422);
  });
});

describe("a NUL character in an offline queue", () => {
  it("rejects only that write; the rest of the queue still syncs", async () => {
    const [cat] = await t.db.select().from(expenseCategories).limit(1);
    const mutations = [
      { id: uuidv7(), method: "POST", path: "/expenses", body: { id: uuidv7(), categoryId: cat.id, amountPt: 1000, paidBy: "محمد\u0000", fromCash: false } },
      { id: uuidv7(), method: "POST", path: "/expenses", body: { id: uuidv7(), categoryId: cat.id, amountPt: 1000, paidBy: "محمد", fromCash: false } },
    ];
    const r = await t.app.inject({ method: "POST", url: "/sync/push", headers: t.as(t.adminToken), payload: { mutations } });
    expect(r.statusCode).toBe(200);
    expect(r.json().results.map((x: { status: string; httpStatus: number }) => [x.status, x.httpStatus])).toEqual([["rejected", 422], ["ok", 201]]);
  });
});

describe("stock levels stored before the limits", () => {
  it("a purchase onto a level already past 2^53 is a clear 422, not a 500", async () => {
    const part = await makeItem(t.db, { code: "S1-H", name: "قطعة رصيدها ضخم", type: "part", pricePt: 10_000 });
    const supplierId = (await call("POST", "/suppliers", { name: "مورد الرصيد الضخم" })).json().id;
    const buy = (units: number) => call("POST", "/purchases", { id: uuidv7(), supplierId, purchaseDate: "2026-12-15", payment: "credit", lines: [{ variantId: part.variantId, qtyMilli: qty(units), unitCostPt: 5000 }] });
    expect((await buy(1)).statusCode).toBe(201);
    await t.db.update(stockLevels).set({ qtyMilli: 2 ** 53 + 2 }).where(eq(stockLevels.variantId, part.variantId));
    const r = await buy(1);
    okOr422(r);
    expect(r.statusCode).toBe(422);
  });
});

