/**
 * Step S3b: what the sales-return screen needs from the server. One read per statement (what was returned, by whom, for how
 * much, how much went back through a payment method), the old-price rule on it, and a write that is safe to repeat and
 * refuses what makes no sense (credit to a counter buyer, a return from a Byte archive statement, amounts hidden from the user).
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { cashMovements, statements, users } from "../src/db/schema";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

type Method = "cash" | "instapay" | "card" | "credit";
const call = (method: "GET" | "POST", url: string, payload?: unknown, token = t.adminToken) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const pay = (methodId: Method, amountPt: number) => ({ methodId, amountPt, ...(methodId === "instapay" || methodId === "card" ? { reference: "R-1" } : {}) });
const stockOf = async (itemId: string) => (await call("GET", `/items/${itemId}`)).json().variants[0].qtyMilli as number;
const drawer = async () => Number((await t.db.select({ s: sql<string>`coalesce(sum(${cashMovements.amountPt}), 0)` }).from(cashMovements))[0].s);

let seq = 0;
/** A direct sale of `units` of a fresh part (price 100): to a registered customer, or to a counter buyer when `counter`. */
async function sale(units: number, payments: ReturnType<typeof pay>[], counter = false) {
  const part = await makeItem(t.db, { code: `SR-${++seq}`, name: `فلتر ${seq}`, type: "part", pricePt: egp(100) });
  await stockIn(t.db, part.variantId, 10, egp(40));
  const customerId = counter ? undefined : (await makeWorkOrder(t.db, t.engineerId)).customerId;
  const id = uuidv7();
  const r = await call("POST", "/direct-sales", { id, ...(customerId ? { customerId } : { buyerName: "عم سيد" }), lines: [{ variantId: part.variantId, qtyMilli: qty(units) }], payments });
  expect(r.statusCode, r.body).toBe(201);
  const st = (await call("GET", `/statements/${id}`)).json();
  return { id, part, lineId: st.lines[0].id as string };
}
const body = (statementId: string, lineId: string, units: number, refundMethodId: Method) =>
  ({ id: uuidv7(), statementId, lines: [{ lineId, qtyMilli: qty(units) }], refundMethodId, reason: "القطعة مش مناسبة" });

describe("GET /statements/:id/returns", () => {
  it("a sale with no return: nothing returned, nothing paid back", async () => {
    const s = await sale(2, [pay("cash", egp(200))]);
    const r = await call("GET", `/statements/${s.id}/returns`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ returned: {}, paidBackPt: 0, totalPt: 0, returns: [] });
  });

  it("lists each return with its lines, who made it and how the money went back; sums per line", async () => {
    const s = await sale(5, [pay("cash", egp(500))]);
    expect((await call("POST", "/sales-returns", body(s.id, s.lineId, 2, "cash"))).statusCode).toBe(201);
    expect((await call("POST", "/sales-returns", body(s.id, s.lineId, 1, "credit"))).statusCode).toBe(201);
    const r = (await call("GET", `/statements/${s.id}/returns`)).json();
    expect(r.returned).toEqual({ [s.lineId]: qty(3) });
    expect(r.totalPt).toBe(egp(300));
    expect(r.paidBackPt).toBe(egp(200)); // the credit one went to the customer's account, not through a payment
    expect(r.returns).toHaveLength(2);
    expect(r.returns[0]).toMatchObject({ refundMethodId: "cash", totalPt: egp(200), reason: "القطعة مش مناسبة", by: "أحمد الطنطاوي", lines: [{ lineId: s.lineId, name: expect.stringMatching(/^فلتر/), qtyMilli: qty(2), valuePt: egp(200) }] });
    expect(r.returns[1]).toMatchObject({ refundMethodId: "credit", totalPt: egp(100), lines: [{ qtyMilli: qty(1), valuePt: egp(100) }] });
    expect(typeof r.returns[0].number).toBe("number");
    expect(typeof r.returns[0].createdAt).toBe("string");
    // Anyone who can open the statement can see its returns (engineers included).
    expect((await call("GET", `/statements/${s.id}/returns`, undefined, t.engineerToken)).statusCode).toBe(200);
  });

  it("404 for a statement that does not exist", async () => {
    expect((await call("GET", `/statements/${uuidv7()}/returns`)).statusCode).toBe(404);
  });

  it("old prices hidden from the user: quantities stay, every amount goes, and no return can be made", async () => {
    const s = await sale(3, [pay("cash", egp(300))]);
    expect((await call("POST", "/sales-returns", body(s.id, s.lineId, 1, "cash"))).statusCode).toBe(201);
    await t.db.update(statements).set({ statementDate: "2026-01-01" }).where(eq(statements.id, s.id));
    await t.db.update(users).set({ priceHistoryLimit: 0 }).where(eq(users.id, t.adminId));
    try {
      const r = (await call("GET", `/statements/${s.id}/returns`)).json();
      expect(r).toMatchObject({ returned: { [s.lineId]: qty(1) }, paidBackPt: null, totalPt: null, pricesHidden: true });
      expect(r.returns[0]).toMatchObject({ totalPt: null, lines: [{ qtyMilli: qty(1), valuePt: null }] });
      const no = await call("POST", "/sales-returns", body(s.id, s.lineId, 1, "cash"));
      expect(no.statusCode).toBe(403);
      expect(no.json().error.code).toBe("prices_hidden");
    } finally {
      await t.db.update(users).set({ priceHistoryLimit: null }).where(eq(users.id, t.adminId));
    }
  });
});

describe("POST /sales-returns from the screen", () => {
  it("the same return sent twice (a lost answer) is saved once and answers the same number", async () => {
    const s = await sale(4, [pay("cash", egp(400))]);
    const cash0 = await drawer();
    const b = body(s.id, s.lineId, 2, "cash");
    const first = await call("POST", "/sales-returns", b);
    expect(first.statusCode).toBe(201);
    const again = await call("POST", "/sales-returns", b);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(await stockOf(s.part.itemId)).toBe(qty(8));
    expect(await drawer()).toBe(cash0 - egp(200));
    expect((await call("GET", `/statements/${s.id}/returns`)).json().returns).toHaveLength(1);
  });

  it("a counter buyer gets the money back, never a credit on the hidden counter customer", async () => {
    const s = await sale(2, [pay("cash", egp(200))], true);
    const no = await call("POST", "/sales-returns", body(s.id, s.lineId, 1, "credit"));
    expect(no.statusCode).toBe(422);
    expect(no.json().error.code).toBe("counter_credit");
    expect((await call("POST", "/sales-returns", body(s.id, s.lineId, 1, "cash"))).statusCode).toBe(201);
  });

  it("a Byte archive statement takes no return", async () => {
    const s = await sale(2, [pay("cash", egp(200))]);
    await t.db.update(statements).set({ kind: "byte" }).where(eq(statements.id, s.id));
    const no = await call("POST", "/sales-returns", body(s.id, s.lineId, 1, "cash"));
    expect(no.statusCode).toBe(409);
    expect(no.json().error.code).toBe("byte_statement");
  });
});
