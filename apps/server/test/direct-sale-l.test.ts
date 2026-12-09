/** Phase L direct sale: counter buyers kept apart from the customers, typed lines «بند حر», its own log and buyer suggestions. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { egp, qty, uuidv7, WALK_IN_CUSTOMER_ID } from "@jc/core";
import { cashMovements, docLines, statements } from "../src/db/schema";
import { level } from "../src/modules/stock";
import { makeCustomerCar, makeItem, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const drawer = async () => Number((await t.db.select({ s: sql<string>`coalesce(sum(${cashMovements.amountPt}), 0)` }).from(cashMovements))[0].s);

describe("direct sale to a counter buyer", () => {
  it("sells a part and a typed «غسيل» to a counter buyer, pays in full, and lists and suggests him", async () => {
    const part = await makeItem(t.db, { code: "DS-1", name: "فلتر هواء كاونتر", type: "part", pricePt: egp(300) });
    await stockIn(t.db, part.variantId, 5, egp(150));
    const before = await drawer();
    const id = uuidv7();
    const r = await call("POST", "/direct-sales", t.adminToken, {
      id, buyerName: "أحمد", buyerMobile: "01001234567",
      lines: [{ variantId: part.variantId, qtyMilli: qty(1) }, { name: "غسيل", category: "service", qtyMilli: qty(1), unitPricePt: egp(200) }],
      payments: [{ methodId: "cash", amountPt: egp(500) }],
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().totals.amountDuePt).toBe(egp(500));
    const [st] = await t.db.select().from(statements).where(eq(statements.id, id));
    expect(st).toMatchObject({ kind: "direct_sale", customerId: WALK_IN_CUSTOMER_ID, buyerName: "أحمد", buyerMobile: "01001234567" });
    const lines = await t.db.select().from(docLines).where(eq(docLines.statementId, id));
    expect(lines.find((l) => l.name === "غسيل")).toMatchObject({ category: "service", itemId: null, variantId: null, stockQtyMilli: 0, unitPricePt: egp(200) });
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(4)); // only the part leaves stock
    expect(await drawer()).toBe(before + egp(500));

    // The statement screen gets the buyer.
    expect((await call("GET", `/statements/${id}`, t.adminToken)).json()).toMatchObject({ buyerName: "أحمد", buyerMobile: "01001234567" });
    // The statements list names the buyer.
    const listed = (await call("GET", "/statements?kind=direct_sale", t.adminToken)).json().find((x: { id: string }) => x.id === id);
    expect(listed.customer).toMatchObject({ id: WALK_IN_CUSTOMER_ID, name: "أحمد" });
    // Its own log, with the buyer name and the counter flag.
    const log = (await call("GET", `/direct-sales?q=${encodeURIComponent("احمد")}`, t.adminToken)).json();
    expect(log[0]).toMatchObject({ id, buyer: "أحمد", mobile: "01001234567", counter: true, amountDuePt: egp(500), paidPt: egp(500), lineCount: 2 });
    expect(log[0].items).toContain("غسيل");
    // Buyer suggestions come from past counter sales, by name (any alef) or mobile.
    const sug = (await call("GET", `/direct-sales/buyers?q=${encodeURIComponent("أحم")}`, t.adminToken)).json();
    expect(sug).toEqual([{ name: "أحمد", mobile: "01001234567" }]);
    expect((await call("GET", "/direct-sales/buyers?q=0100123", t.adminToken)).json()).toEqual([{ name: "أحمد", mobile: "01001234567" }]);
  });

  it("refuses آجل and a partial payment for a counter buyer", async () => {
    const part = await makeItem(t.db, { code: "DS-2", name: "لمبة كاونتر", type: "part", pricePt: egp(100) });
    await stockIn(t.db, part.variantId, 2, egp(50));
    const body = (payments: unknown[]) => ({ id: uuidv7(), buyerName: "زبون", lines: [{ variantId: part.variantId, qtyMilli: qty(1) }], payments });
    const credit = await call("POST", "/direct-sales", t.adminToken, body([{ methodId: "credit", amountPt: egp(100) }]));
    expect(credit.statusCode).toBe(422);
    expect(credit.json().error.message).toContain("عميل مسجل");
    expect((await call("POST", "/direct-sales", t.adminToken, body([{ methodId: "cash", amountPt: egp(60) }]))).statusCode).toBe(422);
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(2));
  });

  it("needs labor.free for a typed line, but a catalog labor item is fine", async () => {
    const free = await call("POST", "/direct-sales", t.engineerToken, { id: uuidv7(), lines: [{ name: "غسيل", category: "service", qtyMilli: qty(1), unitPricePt: egp(200) }], payments: [{ methodId: "cash", amountPt: egp(200) }] });
    expect(free.statusCode).toBe(403);
    const wash = await makeItem(t.db, { code: "DS-L", name: "ضبط زوايا", type: "labor", pricePt: egp(250) });
    const r = await call("POST", "/direct-sales", t.engineerToken, { id: uuidv7(), lines: [{ variantId: wash.variantId, qtyMilli: qty(1) }], payments: [{ methodId: "cash", amountPt: egp(250) }] });
    expect(r.statusCode).toBe(201);
    expect((await t.db.select().from(statements).where(eq(statements.id, r.json().id)))[0].buyerName).toBe("عميل كاونتر");
  });

  it("keeps the counter customer out of /customers and /lookup", async () => {
    const all = (await call("GET", "/customers?limit=20000", t.adminToken)).json();
    expect(all.rows.some((c: { id: string }) => c.id === WALK_IN_CUSTOMER_ID)).toBe(false);
    expect((await call("GET", `/customers?q=${encodeURIComponent("كاونتر")}`, t.adminToken)).json().rows).toHaveLength(0);
    expect((await call("GET", `/lookup?q=${encodeURIComponent("كاونتر")}`, t.adminToken)).json()).toHaveLength(0);
  });

  it("a registered customer may still buy on credit", async () => {
    const { customerId } = await makeCustomerCar(t.db);
    const part = await makeItem(t.db, { code: "DS-3", name: "مساحة كاونتر", type: "part", pricePt: egp(80) });
    await stockIn(t.db, part.variantId, 1, egp(40));
    const r = await call("POST", "/direct-sales", t.adminToken, { id: uuidv7(), customerId, lines: [{ variantId: part.variantId, qtyMilli: qty(1) }], payments: [{ methodId: "credit", amountPt: egp(80) }] });
    expect(r.statusCode).toBe(201);
    const [st] = await t.db.select().from(statements).where(eq(statements.id, r.json().id));
    expect(st).toMatchObject({ customerId, buyerName: null });
    const row = (await call("GET", "/direct-sales", t.adminToken)).json().find((x: { id: string }) => x.id === st.id);
    expect(row).toMatchObject({ counter: false, buyer: "خالد إبراهيم المصري", paidPt: 0 });
  });
});
