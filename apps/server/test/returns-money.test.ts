/**
 * Step S3: money stays right when a sale has returns and is then cancelled, edited or reopened;
 * the cost of parts follows a reopened job to its new invoice; VAT on returns and on edits.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cairoDay, egp, qty, uuidv7 } from "@jc/core";
import { cashMovements, customerLedger, docLines, payments, stockMovements } from "../src/db/schema";
import { profitSummary } from "../src/modules/reports";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

type Method = "cash" | "instapay" | "card" | "credit";
const call = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });
const pay = (methodId: Method, amountPt: number) => ({ methodId, amountPt, ...(methodId === "instapay" || methodId === "card" ? { reference: "R-1" } : {}) });
const stockOf = async (itemId: string) => (await call("GET", `/items/${itemId}`)).json().variants[0].qtyMilli as number;
const balance = async (customerId: string) => (await t.db.select().from(customerLedger).where(eq(customerLedger.customerId, customerId))).reduce((a, r) => a + r.amountPt, 0);
const netPaid = async (statementId: string) => (await t.db.select().from(payments).where(eq(payments.statementId, statementId))).reduce((a, r) => a + r.amountPt, 0);
const drawer = async () => Number((await t.db.select({ s: sql<string>`coalesce(sum(${cashMovements.amountPt}), 0)` }).from(cashMovements))[0].s);
const today = () => cairoDay(new Date());
const profit = () => profitSummary(t.db, today(), today());
const delta = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(["newSalesPt", "cogsPt", "returnsPt", "returnedCostPt", "profitPt"].map((k) => [k, b[k] - a[k]]));

let seq = 0;
/** A registered customer buys `units` of a fresh part (price 100, cost 40) over the counter. */
async function sale(units: number, payments: ReturnType<typeof pay>[], price = 100) {
  const part = await makeItem(t.db, { code: `RM-${++seq}`, name: `قطعة ${seq}`, type: "part", pricePt: egp(price) });
  await stockIn(t.db, part.variantId, 10, egp(40));
  const wo = await makeWorkOrder(t.db, t.engineerId); // only for a fresh customer
  const id = uuidv7();
  const r = await call("POST", "/direct-sales", { id, customerId: wo.customerId, lines: [{ variantId: part.variantId, qtyMilli: qty(units) }], payments });
  expect(r.statusCode, r.body).toBe(201);
  const st = (await call("GET", `/statements/${id}`)).json();
  return { id, part, customerId: wo.customerId, lineId: st.lines[0].id as string, version: st.version as number, totals: r.json().totals };
}
const giveBack = (statementId: string, lineId: string, units: number, refundMethodId: Method) =>
  call("POST", "/sales-returns", { id: uuidv7(), statementId, lines: [{ lineId, qtyMilli: qty(units) }], refundMethodId, reason: "القطعة مش مناسبة" });
const cancel = (id: string, body: object = {}) => call("POST", `/statements/${id}/cancel`, { reason: "غلط في البيان", ...body });
const edit = async (id: string, body: object) => {
  const v = (await call("GET", `/statements/${id}`)).json().version;
  return call("PATCH", `/statements/${id}`, { expectedVersion: v, reason: "تصحيح", ...body });
};

describe("sales returns", () => {
  it("part of a line, then the rest later; never more than was sold", async () => {
    const s = await sale(5, [pay("cash", egp(500))]);
    const cash0 = await drawer();
    expect((await giveBack(s.id, s.lineId, 2, "cash")).json().totalPt).toBe(egp(200));
    expect(await stockOf(s.part.itemId)).toBe(qty(7));
    expect((await giveBack(s.id, s.lineId, 3, "cash")).json().totalPt).toBe(egp(300));
    expect(await stockOf(s.part.itemId)).toBe(qty(10));
    expect((await giveBack(s.id, s.lineId, 1, "cash")).statusCode).toBe(422);
    expect(await drawer()).toBe(cash0 - egp(500));
    expect(await balance(s.customerId)).toBe(0);
  });

  it("cancel after a return (same method): stock comes back once, the customer gets back only what is still paid", async () => {
    const p0 = await profit();
    const s = await sale(5, [pay("instapay", egp(500))]);
    expect((await giveBack(s.id, s.lineId, 2, "instapay")).statusCode).toBe(201);
    expect(await stockOf(s.part.itemId)).toBe(qty(7));
    expect((await cancel(s.id)).statusCode).toBe(200);
    expect(await stockOf(s.part.itemId)).toBe(qty(10));
    expect(await netPaid(s.id)).toBe(0);
    expect(await balance(s.customerId)).toBe(0);
    // A cancelled sale and its return leave no trace in the profit.
    expect(delta(p0, await profit())).toEqual({ newSalesPt: 0, cogsPt: 0, returnsPt: 0, returnedCostPt: 0, profitPt: 0 });
  });

  it("cancel after a full return refunded by another method (statement 9310) pays nothing back twice", async () => {
    const s = await sale(3, [pay("instapay", egp(300))]);
    expect((await giveBack(s.id, s.lineId, 3, "card")).statusCode).toBe(201);
    expect((await cancel(s.id)).statusCode).toBe(200);
    expect(await netPaid(s.id)).toBe(0);
    expect(await balance(s.customerId)).toBe(0);
    expect(await stockOf(s.part.itemId)).toBe(qty(10));
  });

  it("paid in cash, return kept as credit, then cancelled: the rest of the cash goes back", async () => {
    const s = await sale(5, [pay("cash", egp(500))]);
    const cash0 = await drawer();
    await giveBack(s.id, s.lineId, 2, "credit");
    expect(await balance(s.customerId)).toBe(-egp(200));
    await cancel(s.id);
    expect(await drawer()).toBe(cash0 - egp(500));
    expect(await balance(s.customerId)).toBe(0);
    expect(await stockOf(s.part.itemId)).toBe(qty(10));
  });

  it("sold on credit, return paid in cash, then cancelled: the customer still owes the cash they got", async () => {
    const s = await sale(5, [pay("credit", egp(500))]);
    const cash0 = await drawer();
    await giveBack(s.id, s.lineId, 2, "cash");
    await cancel(s.id);
    expect(await drawer()).toBe(cash0 - egp(200));
    expect(await balance(s.customerId)).toBe(egp(200));
    expect(await stockOf(s.part.itemId)).toBe(qty(10));
  });

  it("edit after a return: notes alone save; payments are what is still paid; returned units stay put", async () => {
    const s = await sale(5, [pay("instapay", egp(500))]);
    await giveBack(s.id, s.lineId, 2, "instapay");
    expect((await edit(s.id, { notDone: "ملاحظة" })).statusCode).toBe(200);
    const r = await edit(s.id, { payments: [pay("cash", egp(300))] });
    expect(r.statusCode, r.body).toBe(200);
    expect(await netPaid(s.id)).toBe(egp(300));
    expect(await balance(s.customerId)).toBe(0);
    expect(await stockOf(s.part.itemId)).toBe(qty(7));
    // Not below what was returned, not removed, not repriced.
    expect((await edit(s.id, { lines: [{ id: s.lineId, qtyMilli: qty(1) }] })).statusCode).toBe(422);
    expect((await edit(s.id, { lines: [{ id: s.lineId, remove: true }] })).statusCode).toBe(422);
    expect((await edit(s.id, { lines: [{ id: s.lineId, unitPricePt: egp(90) }] })).statusCode).toBe(422);
    // One unit less: one more comes back to the shelf, and 100 less is due.
    const less = await edit(s.id, { lines: [{ id: s.lineId, qtyMilli: qty(4) }], payments: [pay("cash", egp(200))] });
    expect(less.statusCode, less.body).toBe(200);
    expect(await stockOf(s.part.itemId)).toBe(qty(8));
    expect(await balance(s.customerId)).toBe(0);
    // Cancel at the end still balances.
    await cancel(s.id);
    expect(await stockOf(s.part.itemId)).toBe(qty(10));
    expect(await netPaid(s.id)).toBe(0);
    expect(await balance(s.customerId)).toBe(0);
  });

  it("edit after a return refunded by another method keeps the books straight", async () => {
    const s = await sale(5, [pay("instapay", egp(500))]);
    await giveBack(s.id, s.lineId, 2, "card");
    expect((await edit(s.id, { notDone: "ملاحظة" })).statusCode).toBe(200);
    const r = await edit(s.id, { payments: [pay("instapay", egp(300))] });
    expect(r.statusCode, r.body).toBe(200);
    expect(await netPaid(s.id)).toBe(egp(300));
    expect(await balance(s.customerId)).toBe(0);
  });
});

describe("cancel and reopen: parts cost follows the job", () => {
  async function job(units: number) {
    const part = await makeItem(t.db, { code: `RJ-${++seq}`, name: `قطعة شغل ${seq}`, type: "part", pricePt: egp(100) });
    await stockIn(t.db, part.variantId, 10, egp(40));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    expect((await call("POST", `/work-orders/${wo.id}/lines`, { variantId: part.variantId, qtyMilli: qty(units) })).statusCode).toBe(201);
    const first = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, payments: [pay("cash", egp(100 * units))] });
    expect(first.statusCode, first.body).toBe(201);
    return { wo, part, first: first.json().id as string };
  }
  const lineOf = async (statementId: string) => (await call("GET", `/statements/${statementId}`)).json().lines[0].id as string;

  it("the new invoice carries the parts cost", async () => {
    const p0 = await profit();
    const { wo, part, first } = await job(3);
    expect((await cancel(first, { reopen: true })).statusCode).toBe(200);
    expect(await stockOf(part.itemId)).toBe(qty(7));
    const second = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, payments: [pay("cash", egp(300))] });
    expect(second.statusCode).toBe(201);
    expect(delta(p0, await profit())).toEqual({ newSalesPt: egp(300), cogsPt: egp(120), returnsPt: 0, returnedCostPt: 0, profitPt: egp(180) });
  });

  it("return, reopen, invoice again, return again", async () => {
    const p0 = await profit();
    const { wo, part, first } = await job(5);
    expect((await giveBack(first, await lineOf(first), 2, "cash")).statusCode).toBe(201);
    expect(await stockOf(part.itemId)).toBe(qty(7));
    expect((await cancel(first, { reopen: true })).statusCode).toBe(200);
    expect(await stockOf(part.itemId)).toBe(qty(7)); // three still on the car
    expect(await balance(wo.customerId)).toBe(0);
    const lines = (await call("GET", `/work-orders/${wo.id}`)).json().lines as { qtyMilli: number }[];
    expect(lines.map((l) => l.qtyMilli)).toEqual([qty(3)]);
    const second = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, payments: [pay("cash", egp(300))] });
    expect(second.statusCode, second.body).toBe(201);
    const sid = second.json().id as string;
    expect(await balance(wo.customerId)).toBe(0);
    const line2 = await lineOf(sid);
    expect((await giveBack(sid, line2, 1, "cash")).json().totalPt).toBe(egp(100));
    expect((await giveBack(sid, line2, 3, "cash")).statusCode).toBe(422);
    expect(await stockOf(part.itemId)).toBe(qty(8));
    expect(await balance(wo.customerId)).toBe(0);
    expect(delta(p0, await profit())).toEqual({ newSalesPt: egp(300), cogsPt: egp(120), returnsPt: egp(100), returnedCostPt: egp(40), profitPt: egp(120) });
    // The stock ledger agrees with the shelf.
    const [{ q }] = await t.db.select({ q: sql<string>`sum(${stockMovements.qtyMilli})` }).from(stockMovements).where(eq(stockMovements.variantId, part.variantId));
    expect(Number(q)).toBe(qty(8));
  });

  it("a fully returned line does not come back to the job", async () => {
    const { wo, first } = await job(2);
    await giveBack(first, await lineOf(first), 2, "cash");
    await cancel(first, { reopen: true });
    const active = await t.db.select().from(docLines).where(eq(docLines.workOrderId, wo.id));
    expect(active.filter((l) => !l.archivedAt)).toHaveLength(0);
  });
});

describe("VAT", () => {
  const setVat = (enabled: boolean, part = 1400) => call("PUT", "/settings/vat", { value: { enabled, rateBp: { part } } });
  afterAll(async () => { await setVat(false); });

  it("a return gives back the tax paid on it", async () => {
    await setVat(true);
    const p0 = await profit();
    const s = await sale(2, [pay("cash", egp(228))]);
    expect(s.totals.taxPt).toBe(egp(28));
    expect((await giveBack(s.id, s.lineId, 1, "cash")).json().totalPt).toBe(egp(114));
    expect((await giveBack(s.id, s.lineId, 1, "cash")).json().totalPt).toBe(egp(114));
    expect(await balance(s.customerId)).toBe(0);
    // Profit counts sales and returns without VAT: a sale returned whole earns nothing.
    expect(delta(p0, await profit())).toEqual({ newSalesPt: egp(228), cogsPt: egp(80), returnsPt: egp(200), returnedCostPt: egp(80), profitPt: 0 });
  });

  it("an edit keeps the VAT the statement was saved with", async () => {
    await setVat(true, 1400);
    const s = await sale(1, [pay("cash", egp(114))]);
    await setVat(true, 2000);
    const r = await edit(s.id, { notDone: "ملاحظة" });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().totals.amountDuePt).toBe(egp(114));
    await setVat(false);
    const plain = await sale(1, [pay("cash", egp(100))]);
    await setVat(true, 1400);
    const r2 = await edit(plain.id, { notDone: "ملاحظة" });
    expect(r2.statusCode, r2.body).toBe(200);
    expect(r2.json().totals.amountDuePt).toBe(egp(100));
  });
});
