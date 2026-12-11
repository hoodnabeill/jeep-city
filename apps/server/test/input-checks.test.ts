/** Stress-test fixes, step 5: clean mobiles, duplicate warnings, a second open job, oversized discounts, zero sales. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { makeCustomerCar, makeItem, makeWorkOrder, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });

describe("input checks", () => {
  it("stores one clean mobile form and refuses non-mobiles", async () => {
    for (const [raw, stored] of [["0100 123 4567", "01001234567"], ["٠١١٢٢٣٣٤٤٥٥", "01122334455"], ["+20 127 334 9081", "01273349081"], ["", null]] as const) {
      const r = await call("POST", "/customers", { name: "رقم " + raw, mobile: raw });
      expect(r.statusCode).toBe(201);
      expect((await call("GET", `/customers/${r.json().id}`)).json().mobile).toBe(stored);
    }
    for (const bad of ["abc", "0123", "0224567890"]) expect((await call("POST", "/customers", { name: "غلط", mobile: bad })).json().error.code).toBe("bad_mobile");
    // A spaced number is found by search however it is typed.
    expect((await call("GET", "/customers?q=01001234567")).json().rows).toHaveLength(1);
  });

  it("warns about a mobile or plate that already exists, and saves anyway when asked", async () => {
    const first = await call("POST", "/customers", { name: "أصلي", mobile: "01009998877" });
    const dup = await call("POST", "/customers", { name: "مكرر", mobile: "0100 999 8877" });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toMatchObject({ code: "mobile_exists", details: { customerId: first.json().id, name: "أصلي" } });
    expect((await call("POST", "/customers", { name: "مكرر", mobile: "01009998877", allowDuplicate: true })).statusCode).toBe(201);

    const car = { customerId: first.json().id, plateType: "private", plateLetters: "ن ب", plateDigits: "7788" };
    expect((await call("POST", "/vehicles", car)).statusCode).toBe(201);
    const pd = await call("POST", "/vehicles", { ...car, plateLetters: "ن  ب" });
    expect(pd.json().error).toMatchObject({ code: "plate_exists", details: { name: "أصلي" } });
    expect((await call("POST", "/vehicles", { ...car, allowDuplicate: true })).statusCode).toBe(201);
  });

  it("warns before a second open job for a car already in the shop", async () => {
    const { vehicleId } = await makeCustomerCar(t.db);
    const a = await call("POST", "/work-orders", { id: uuidv7(), vehicleId, odometerIn: 1000, complaint: "أول" });
    const b = await call("POST", "/work-orders", { id: uuidv7(), vehicleId, odometerIn: 1000, complaint: "تاني" });
    expect(b.statusCode).toBe(409);
    expect(b.json().error).toMatchObject({ code: "car_in_shop", details: { workOrderId: a.json().id, number: a.json().number } });
    expect((await call("POST", "/work-orders", { id: uuidv7(), vehicleId, odometerIn: 1000, complaint: "تاني", allowSecond: true })).statusCode).toBe(201);
  });

  it("refuses a discount bigger than its section, and a direct sale of zero", async () => {
    const labor = await makeItem(t.db, { code: "IC-L", name: "كشف", type: "labor", pricePt: egp(300) });
    const wo = await makeWorkOrder(t.db, t.engineerId, 77001);
    await call("POST", `/work-orders/${wo.id}/lines`, { variantId: labor.variantId, qtyMilli: qty(1) });
    const r = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, discounts: { labor: { mode: "amount", valuePt: egp(3000) } }, payments: [] });
    expect(r.json().error.code).toBe("discount_too_big");
    expect((await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, discounts: { labor: { mode: "amount", valuePt: egp(300) } }, payments: [] })).statusCode).toBe(201);
    const z = await call("POST", "/direct-sales", { id: uuidv7(), buyerName: "زبون", lines: [{ name: "بند", category: "part", qtyMilli: qty(1), unitPricePt: 0 }], payments: [] });
    expect(z.json().error.code).toBe("zero_sale");
  });
});
