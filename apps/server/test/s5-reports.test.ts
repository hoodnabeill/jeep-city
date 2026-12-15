/** «التقارير» without «يشوف سعر التكلفة والربح» shows no cost or profit; the debts report needs «يشوف أرصدة ومديونيات العملاء». */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
const call = (url: string, token: string) => t.app.inject({ method: "GET", url, headers: t.as(token) });
const q = "from=2020-01-01&to=2099-12-31";
type Rep = { columns: { key: string }[]; rows: Record<string, unknown>[]; totals?: Record<string, number>; summary?: Record<string, number> };
beforeAll(async () => {
  t = await setup();
  const part = await makeItem(t.db, { code: "S5-RP", name: "طنبورة فرامل", type: "part", pricePt: egp(1000) });
  await stockIn(t.db, part.variantId, 10, egp(600));
  const wo = await makeWorkOrder(t.db, t.engineerId);
  await t.app.inject({ method: "POST", url: `/work-orders/${wo.id}/lines`, headers: t.as(t.adminToken), payload: { variantId: part.variantId, qtyMilli: qty(1) } });
  const st = await t.app.inject({ method: "POST", url: "/statements", headers: t.as(t.adminToken), payload: { id: uuidv7(), workOrderId: wo.id, payments: [{ methodId: "credit", amountPt: egp(1000) }] } });
  expect(st.statusCode).toBe(201);
});
afterAll(async () => { await t.close(); });

const text = (r: Rep) => JSON.stringify(r);

describe("reports without cost.view", () => {
  it("sales, daily, stock value and slow movers carry no cost or profit; income and debts are refused", async () => {
    const rep = await userWith(t, ["report.view"]);
    const sales = (await call(`/reports/sales?${q}`, rep.token)).json() as Rep;
    expect(sales.rows.length).toBeGreaterThan(0);
    for (const k of ["cogsPt", "profitPt", "returnedCostPt"]) expect(sales.summary ?? {}).not.toHaveProperty(k);

    const daily = (await call(`/reports/daily?${q}`, rep.token)).json() as Rep;
    expect(daily.rows.some((r) => r.section === "المبيعات")).toBe(true);
    expect(daily.rows.some((r) => r.section === "الربح")).toBe(false);

    const stock = (await call(`/reports/stock-value?${q}`, rep.token)).json() as Rep;
    expect(stock.rows.length).toBeGreaterThan(0);
    expect(stock.columns.map((c) => c.key)).not.toContain("cost");
    expect(stock.columns.map((c) => c.key)).not.toContain("value");
    expect(stock.rows.every((r) => !("cost" in r) && !("value" in r))).toBe(true);
    expect(stock.totals ?? {}).not.toHaveProperty("value");
    expect(text(stock)).not.toContain(String(egp(600)));

    const slow = (await call(`/reports/slow-movers?${q}`, rep.token)).json() as Rep;
    expect(slow.columns.map((c) => c.key)).not.toContain("value");
    expect(slow.rows.every((r) => !("value" in r))).toBe(true);

    expect((await call(`/reports/income?${q}`, rep.token)).statusCode).toBe(403);
    expect((await call(`/reports/debts?${q}`, rep.token)).statusCode).toBe(403);
    const list = ((await call("/reports", rep.token)).json() as { id: string }[]).map((r) => r.id);
    expect(list).toContain("sales");
    expect(list).not.toContain("income");
    expect(list).not.toContain("debts");
  });

  it("with cost.view and customer.viewBalance the same reports are whole", async () => {
    const full = await userWith(t, ["report.view", "cost.view", "customer.viewBalance"]);
    const sales = (await call(`/reports/sales?${q}`, full.token)).json() as Rep;
    expect(sales.summary).toHaveProperty("profitPt");
    expect(sales.summary).toHaveProperty("cogsPt");
    expect(((await call(`/reports/daily?${q}`, full.token)).json() as Rep).rows.some((r) => r.section === "الربح")).toBe(true);
    expect(((await call(`/reports/stock-value?${q}`, full.token)).json() as Rep).columns.map((c) => c.key)).toContain("cost");
    expect((await call(`/reports/income?${q}`, full.token)).statusCode).toBe(200);
    const debts = (await call(`/reports/debts?${q}`, full.token)).json() as Rep;
    expect(debts.rows.length).toBeGreaterThan(0);
    // the admin (role defaults) is unchanged
    expect((await call(`/reports/income?${q}`, t.adminToken)).statusCode).toBe(200);
  });
});
