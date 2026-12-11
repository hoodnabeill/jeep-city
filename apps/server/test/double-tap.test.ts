/** Stress-test fixes, step 3: the same new job, customer, car or invoice sent twice is saved once and answered "saved". */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { customers, statements, vehicles, workOrders } from "../src/db/schema";
import { makeCustomerCar, makeItem, makeWorkOrder, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (url: string, payload: unknown, token = t.adminToken) => t.app.inject({ method: "POST", url, headers: t.as(token), payload: payload as object });
const twice = async (url: string, payload: unknown) => [await call(url, payload), ...(await Promise.all([call(url, payload), call(url, payload)]))];

describe("double tap", () => {
  it("new customer and new car (with chassis)", async () => {
    const cid = uuidv7();
    const rc = await twice("/customers", { id: cid, name: "عميل مكرر الضغط", mobile: "01001112233" });
    expect(rc.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(await t.db.select().from(customers).where(eq(customers.id, cid))).toHaveLength(1);
    const vid = uuidv7();
    const rv = await twice("/vehicles", { id: vid, customerId: cid, plateType: "private", plateLetters: "ط ر", plateDigits: "5511", chassis: "1C4RJFAG5FC000777", make: "Jeep" });
    expect(rv.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(await t.db.select().from(vehicles).where(eq(vehicles.id, vid))).toHaveLength(1);
    // A different car with the same chassis is still refused.
    expect((await call("/vehicles", { id: uuidv7(), customerId: cid, plateType: "private", chassis: "1C4RJFAG5FC000777" })).statusCode).toBe(409);
  });

  it("new job: one job, one number, every answer 201 with that number", async () => {
    const { vehicleId } = await makeCustomerCar(t.db);
    const id = uuidv7();
    const r = await twice("/work-orders", { id, vehicleId, odometerIn: 1000, complaint: "ضغطتين" });
    expect(r.map((x) => x.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(r.map((x) => x.json().number)).size).toBe(1);
    expect(await t.db.select().from(workOrders).where(eq(workOrders.id, id))).toHaveLength(1);
  });

  it("invoice: a repeat gets the saved invoice back", async () => {
    const labor = await makeItem(t.db, { code: "DT-L", name: "كشف", type: "labor", pricePt: egp(200) });
    const wo = await makeWorkOrder(t.db, t.engineerId, 99001);
    await call(`/work-orders/${wo.id}/lines`, { variantId: labor.variantId, qtyMilli: qty(1) });
    const body = { id: uuidv7(), workOrderId: wo.id, payments: [{ methodId: "cash", amountPt: egp(200) }] };
    const r = await twice("/statements", body);
    expect(r.map((x) => x.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(r.map((x) => x.json().number)).size).toBe(1);
    expect(await t.db.select().from(statements).where(eq(statements.workOrderId, wo.id))).toHaveLength(1);
    // A different invoice for the same job is still refused.
    expect((await call("/statements", { ...body, id: uuidv7() })).statusCode).toBe(409);
  });
});
