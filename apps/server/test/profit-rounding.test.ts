/** D-104: the profit summary's cost of goods and returned cost, and «أكثر الأصناف مبيعًا», value each row half-up like core lineValuePt (D-07). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cairoDay, lineValuePt, qty, uuidv7 } from "@jc/core";
import { profitSummary } from "../src/modules/reports";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t?.close(); });
const call = (method: "GET" | "POST", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });
const today = () => cairoDay(new Date());

describe("profit rounding", () => {
  it("1.5 units at cost 3.33 cost 5.00, not 4.99, in the profit summary, its returns, and top items", async () => {
    const part = await makeItem(t.db, { code: "PR-1", name: "صنف تقريب الربح", type: "part", pricePt: 333 });
    await stockIn(t.db, part.variantId, 10, 333);
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const before = await profitSummary(t.db, today(), today());
    const id = uuidv7();
    const sale = await call("POST", "/direct-sales", { id, customerId: wo.customerId, lines: [{ variantId: part.variantId, qtyMilli: qty(1.5) }], payments: [{ methodId: "cash", amountPt: lineValuePt(qty(1.5), 333) }] });
    expect(sale.statusCode, sale.body).toBe(201);
    expect(lineValuePt(qty(1.5), 333)).toBe(500);
    const mid = await profitSummary(t.db, today(), today());
    expect(mid.cogsPt - before.cogsPt).toBe(500);

    const top = (await call("GET", `/reports/top-items?from=${today()}&to=${today()}`)).json();
    expect(top.rows.find((r: { code: string }) => r.code === "PR-1")).toMatchObject({ value: 500 });

    const lineId = (await call("GET", `/statements/${id}`)).json().lines[0].id;
    const back = await call("POST", "/sales-returns", { id: uuidv7(), statementId: id, lines: [{ lineId, qtyMilli: qty(1.5) }], refundMethodId: "cash", reason: "تجربة التقريب" });
    expect(back.statusCode, back.body).toBe(201);
    const after = await profitSummary(t.db, today(), today());
    expect(after.returnedCostPt - mid.returnedCostPt).toBe(500);
  });
});
