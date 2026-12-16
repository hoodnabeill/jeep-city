/**
 * H4: every money route checks the picked payment method with one helper. This pins each route's rule: an inactive
 * method, credit (آجل) where it is refused, a missing reference, a receiver on cash, and drawer money on a non-cash method.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { egp, qty, uuidv7 } from "@jc/core";
import { paymentMethods, users } from "../src/db/schema";
import { makeCustomerCar, makeItem, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });
const code = async (r: ReturnType<typeof call>) => { const x = await r; return x.statusCode === 422 ? x.json().error.code : x.statusCode; };

let customerId = "", variantId = "", categoryId = "", supplierId = "";
beforeAll(async () => {
  t = await setup();
  await t.db.update(paymentMethods).set({ active: false }).where(eq(paymentMethods.id, "vodafone_cash"));
  await t.db.update(users).set({ instapayNumber: "01012345678" }).where(eq(users.id, t.engineerId));
  ({ customerId } = await makeCustomerCar(t.db));
  ({ variantId } = await makeItem(t.db, { code: "PM-1", name: "فلتر هواء", type: "part", pricePt: egp(100) }));
  await stockIn(t.db, variantId, 50, egp(60));
  expect((await call("POST", "/cash/open", { openingPt: egp(5000) })).statusCode).toBe(201);
  categoryId = (await call("POST", "/expense-categories", { name: "بنزين" })).json().id;
  supplierId = (await call("POST", "/suppliers", { name: "مورد الطرق" })).json().id;
});
afterAll(async () => { await t?.close(); });

describe("payment method rules per route", () => {
  it("expenses: active, never credit, from the drawer only cash; no reference asked", async () => {
    const e = (paymentMethodId: string, fromCash: boolean) => call("POST", "/expenses", { categoryId, amountPt: egp(10), paymentMethodId, fromCash });
    expect(await code(e("vodafone_cash", false))).toBe("bad_method");
    expect(await code(e("credit", false))).toBe("bad_method");
    expect(await code(e("nope", false))).toBe("bad_method");
    expect(await code(e("card", true))).toBe("not_cash");
    expect(await code(e("card", false))).toBe(201);
    expect(await code(e("cash", true))).toBe(201);
  });

  it("staff entries: the same rule as expenses", async () => {
    const s = (paymentMethodId: string, fromCash: boolean) => call("POST", "/staff/entries", { userId: t.engineerId, kind: "advance", amountPt: egp(10), paymentMethodId, fromCash });
    expect(await code(s("vodafone_cash", false))).toBe("bad_method");
    expect(await code(s("credit", false))).toBe("bad_method");
    expect(await code(s("card", true))).toBe("not_cash");
    expect(await code(s("card", false))).toBe(201);
    expect(await code(s("cash", true))).toBe(201);
  });

  it("suppliers: a usual method and a payment are real active methods; a payment needs its reference", async () => {
    expect(await code(call("PATCH", `/suppliers/${supplierId}`, { name: "مورد الطرق", paymentMethodId: "credit" }))).toBe("bad_method");
    expect(await code(call("PATCH", `/suppliers/${supplierId}`, { name: "مورد الطرق", paymentMethodId: "vodafone_cash" }))).toBe("bad_method");
    const p = (methodId: string, reference?: string) => call("POST", `/suppliers/${supplierId}/payments`, { methodId, amountPt: egp(5), reference });
    expect(await code(p("vodafone_cash", "123"))).toBe("bad_method");
    expect(await code(p("credit"))).toBe("bad_method");
    expect(await code(p("card"))).toBe("reference_required");
    expect(await code(p("card", "123"))).toBe(201);
    expect(await code(p("cash"))).toBe(201);
  });

  it("customer debt payments: a real active method, its reference, a receiver only on a transfer", async () => {
    // Give the customer a debt first: a direct sale on credit.
    expect((await call("POST", "/direct-sales", { id: uuidv7(), customerId, lines: [{ variantId, qtyMilli: qty(5) }], payments: [{ methodId: "credit", amountPt: egp(500) }] })).statusCode).toBe(201);
    const p = (methodId: string, o: { reference?: string; receiverId?: string } = {}) => call("POST", `/customers/${customerId}/payments`, { methodId, amountPt: egp(10), ...o });
    expect(await code(p("vodafone_cash", { reference: "1" }))).toBe("bad_method");
    expect(await code(p("credit"))).toBe("bad_method");
    expect(await code(p("instapay"))).toBe("reference_required");
    expect(await code(p("cash", { receiverId: t.engineerId }))).toBe("bad_receiver");
    expect(await code(p("instapay", { reference: "1", receiverId: t.adminId }))).toBe("bad_receiver"); // no InstaPay number
    expect(await code(p("instapay", { reference: "1", receiverId: t.engineerId }))).toBe(201);
    expect(await code(p("cash"))).toBe(201);
  });

  it("direct sales (statement payments): active, credit allowed, reference, receiver only on a transfer", async () => {
    const sale = (pay: object) => call("POST", "/direct-sales", { id: uuidv7(), customerId, lines: [{ variantId, qtyMilli: qty(1) }], payments: [{ amountPt: egp(100), ...pay }] });
    expect(await code(sale({ methodId: "vodafone_cash", reference: "1" }))).toBe("bad_method");
    expect(await code(sale({ methodId: "card" }))).toBe("reference_required");
    expect(await code(sale({ methodId: "cash", receiverId: t.engineerId }))).toBe("bad_receiver");
    expect(await code(sale({ methodId: "credit", receiverId: t.engineerId }))).toBe("bad_receiver");
    expect(await code(sale({ methodId: "credit" }))).toBe(201);
    // The counter buyer has no account: no credit, before any other check.
    expect(await code(call("POST", "/direct-sales", { id: uuidv7(), lines: [{ variantId, qtyMilli: qty(1) }], payments: [{ methodId: "credit", amountPt: egp(100) }] }))).toBe("counter_credit");
  });

  it("sales returns: an active refund method, credit allowed for a registered customer; no reference asked", async () => {
    const stId = uuidv7();
    expect((await call("POST", "/direct-sales", { id: stId, customerId, lines: [{ variantId, qtyMilli: qty(3) }], payments: [{ methodId: "cash", amountPt: egp(300) }] })).statusCode).toBe(201);
    const st = (await call("GET", `/statements/${stId}`)).json();
    const ret = (refundMethodId: string) => call("POST", "/sales-returns", { id: uuidv7(), statementId: stId, lines: [{ lineId: st.lines[0].id, qtyMilli: qty(1) }], refundMethodId, reason: "مش مناسبة" });
    expect(await code(ret("vodafone_cash"))).toBe("bad_method");
    expect(await code(ret("nope"))).toBe("bad_method");
    expect(await code(ret("card"))).toBe(201);
    expect(await code(ret("credit"))).toBe(201);
  });
});
