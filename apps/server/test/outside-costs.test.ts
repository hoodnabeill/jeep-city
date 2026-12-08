/** Phase K item 4: outside costs («مصاريف خارج المحل»): method and source, a work-order link, and billing the customer as one service line. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cairoDay, egp, uuidv7 } from "@jc/core";
import { cashMovements, docLines, expenses, workOrders } from "../src/db/schema";
import { makeWorkOrder, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
type Cat = { id: string; name: string; outside: boolean };
const today = cairoDay();
const drawerRows = (expenseId: string) => t.db.select().from(cashMovements).where(eq(cashMovements.refId, expenseId));
const expected = async () => ((await call("GET", "/cash/current", t.adminToken)).json() as { expectedPt: number }).expectedPt;
let cat: (name: string) => Cat;

describe("outside costs", () => {
  beforeAll(async () => {
    expect((await call("POST", "/cash/open", t.adminToken, { openingPt: egp(1000) })).statusCode).toBe(201);
    const all = (await call("GET", "/expense-categories", t.adminToken)).json() as Cat[];
    cat = (name) => all.find((c) => c.name === name && c.outside)!;
  });

  it("the four outside categories come with the outside flag", async () => {
    for (const n of ["شغل برا / خراطة", "أوبر ومواصلات", "أكل", "أخرى"]) expect(cat(n)).toBeTruthy();
  });

  it("«خراطة» 300 cash from the drawer billed at 400: one −300 drawer row, one 400 service line, listed on the work order", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const before = await expected();
    const id = uuidv7();
    const body = { id, categoryId: cat("شغل برا / خراطة").id, amountPt: egp(300), fromCash: true, paymentMethodId: "cash", workOrderId: wo.id, supplier: "ورشة الأمل", billPricePt: egp(400) };
    const r = await call("POST", "/expenses", t.adminToken, body);
    expect(r.statusCode).toBe(201);
    expect(await drawerRows(id)).toMatchObject([{ amountPt: -egp(300), kind: "expense" }]);
    expect(await expected()).toBe(before - egp(300));
    const lines = await t.db.select().from(docLines).where(eq(docLines.workOrderId, wo.id));
    expect(lines).toMatchObject([{ category: "service", name: "شغل برا / خراطة · ورشة الأمل", qtyMilli: 1000, unitPricePt: egp(400) }]);
    const [row] = await t.db.select().from(expenses).where(eq(expenses.id, id));
    expect(row).toMatchObject({ billLineId: lines[0].id, workOrderId: wo.id, supplier: "ورشة الأمل", paymentMethodId: "cash", fromCash: true });
    // A repeat (a double tap, a queued retry) writes nothing new.
    expect((await call("POST", "/expenses", t.adminToken, body)).statusCode).toBe(200);
    expect(await drawerRows(id)).toHaveLength(1);
    expect(await t.db.select().from(docLines).where(eq(docLines.workOrderId, wo.id))).toHaveLength(1);

    const listed = (await call("GET", `/expenses?workOrderId=${wo.id}`, t.adminToken)).json();
    expect(listed).toMatchObject([{ e: { id, amountPt: egp(300) }, category: "شغل برا / خراطة", outside: true, method: "كاش", billedPt: egp(400) }]);
    expect(typeof listed[0].workOrderNumber).toBe("number");
    expect((await call("GET", `/expenses?workOrderId=${wo.id}`, t.engineerToken)).statusCode).toBe(403);
  });

  it("فودافون كاش writes no drawer row; fromCash with a non-cash method is 422; credit is refused", async () => {
    const before = await expected();
    const id = uuidv7();
    expect((await call("POST", "/expenses", t.adminToken, { id, categoryId: cat("أوبر ومواصلات").id, amountPt: egp(80), fromCash: false, paymentMethodId: "vodafone_cash" })).statusCode).toBe(201);
    expect(await drawerRows(id)).toEqual([]);
    expect(await expected()).toBe(before);
    const bad = await call("POST", "/expenses", t.adminToken, { categoryId: cat("أوبر ومواصلات").id, amountPt: egp(80), fromCash: true, paymentMethodId: "vodafone_cash" });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.message).toMatch(/من برا الخزنة/);
    expect((await call("POST", "/expenses", t.adminToken, { categoryId: cat("أخرى").id, amountPt: egp(5), fromCash: false, paymentMethodId: "credit" })).statusCode).toBe(422);
    expect(await expected()).toBe(before);
  });

  it("billing needs an open work order; a closed one is refused and nothing is written", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    await t.db.update(workOrders).set({ status: "closed" }).where(eq(workOrders.id, wo.id));
    const before = await expected();
    const id = uuidv7();
    const r = await call("POST", "/expenses", t.adminToken, { id, categoryId: cat("شغل برا / خراطة").id, amountPt: egp(100), fromCash: true, workOrderId: wo.id, billPricePt: egp(150) });
    expect(r.statusCode).toBe(409);
    expect(await t.db.select().from(expenses).where(eq(expenses.id, id))).toEqual([]);
    expect(await t.db.select().from(docLines).where(eq(docLines.workOrderId, wo.id))).toEqual([]);
    expect(await expected()).toBe(before);
    // Without a work order there is nothing to bill.
    expect((await call("POST", "/expenses", t.adminToken, { categoryId: cat("أخرى").id, amountPt: egp(5), fromCash: false, billPricePt: egp(6) })).statusCode).toBe(422);
    // Linking (no billing) to a delivered car is fine.
    expect((await call("POST", "/expenses", t.adminToken, { categoryId: cat("أوبر ومواصلات").id, amountPt: egp(20), fromCash: false, paymentMethodId: "instapay", workOrderId: wo.id })).statusCode).toBe(201);
  });

  it("the old body (cash drawer form) behaves as before: a cash drawer row, stored as cash, no link", async () => {
    const shop = ((await call("GET", "/expense-categories", t.adminToken)).json() as Cat[]).find((c) => c.name === "مياه" && !c.outside)!;
    const id = uuidv7();
    const r = await call("POST", "/expenses", t.adminToken, { id, categoryId: shop.id, amountPt: egp(12), fromCash: true });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ id });
    expect(await drawerRows(id)).toMatchObject([{ amountPt: -egp(12) }]);
    const [row] = await t.db.select().from(expenses).where(eq(expenses.id, id));
    expect(row).toMatchObject({ paymentMethodId: "cash", workOrderId: null, supplier: null, billLineId: null });
    // An old «من برا الصندوق» body has no method: it stays unknown, not cash.
    const out = uuidv7();
    expect((await call("POST", "/expenses", t.adminToken, { id: out, categoryId: shop.id, amountPt: egp(3), fromCash: false })).statusCode).toBe(201);
    expect((await t.db.select().from(expenses).where(eq(expenses.id, out)))[0].paymentMethodId).toBeNull();
  });

  it("profit counts each outside cost once; the daily report names method and source", async () => {
    const q = `from=${today}&to=${today}`;
    const all = await t.db.select().from(expenses);
    const sales = (await call("GET", `/reports/sales?${q}`, t.adminToken)).json();
    expect(sales.summary.expensesPt).toBe(all.reduce((a, e) => a + e.amountPt, 0));
    const income = (await call("GET", `/reports/income?${q}`, t.adminToken)).json() as { rows: { section: string; item: string; amount: number }[] };
    expect(income.rows.find((r) => r.item === "شغل برا / خراطة")?.amount).toBe(-egp(300));
    const daily = (await call("GET", `/reports/daily?${q}`, t.adminToken)).json() as { rows: { section: string; item: string; amount: number; count: number }[] };
    const out = (item: string) => daily.rows.find((r) => r.section === "المصروفات والمدفوعات" && r.item === item);
    expect(out("مصروفات · شغل برا / خراطة · كاش · من خزنة المحل")).toMatchObject({ amount: egp(300), count: 1 });
    expect(out("مصروفات · أوبر ومواصلات · فودافون كاش · من برا الخزنة")).toMatchObject({ amount: egp(80), count: 1 });
    expect(out("مصروفات · مياه · من برا الخزنة")).toMatchObject({ amount: egp(3) });
  });
});
