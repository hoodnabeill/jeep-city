/** Stress-test fixes, step 2: cancel an invoice and reopen its job, then invoice it again. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { customerLedger, workOrders } from "../src/db/schema";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });
const stockOf = async (itemId: string) => (await call("GET", `/items/${itemId}`)).json().variants[0].qtyMilli as number;
const balance = async (customerId: string) => (await t.db.select().from(customerLedger).where(eq(customerLedger.customerId, customerId))).reduce((a, r) => a + r.amountPt, 0);

describe("cancel and reopen", () => {
  it("reopens the job with its lines and parts, and it can be invoiced again", async () => {
    const part = await makeItem(t.db, { code: "CR-P", name: "طقم فرامل", type: "part", pricePt: egp(1000) });
    const labor = await makeItem(t.db, { code: "CR-L", name: "تركيب فرامل", type: "labor", pricePt: egp(300) });
    await stockIn(t.db, part.variantId, 5, egp(600));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    await call("POST", `/work-orders/${wo.id}/lines`, { variantId: part.variantId, qtyMilli: qty(2) });
    await call("POST", `/work-orders/${wo.id}/lines`, { variantId: labor.variantId, qtyMilli: qty(1) });
    expect(await stockOf(part.itemId)).toBe(qty(3));

    const first = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, payments: [{ methodId: "credit", amountPt: egp(2300) }] });
    expect(first.statusCode).toBe(201);
    expect(await balance(wo.customerId)).toBe(egp(2300));

    const c = await call("POST", `/statements/${first.json().id}/cancel`, { reason: "سعر غلط", reopen: true });
    expect(c.statusCode).toBe(200);
    expect(c.json().reopenedWorkOrderId).toBe(wo.id);
    const [w] = await t.db.select().from(workOrders).where(eq(workOrders.id, wo.id));
    expect(w.status).toBe("ready");
    expect(await stockOf(part.itemId)).toBe(qty(3)); // the parts stay on the car
    expect(await balance(wo.customerId)).toBe(0);
    const lines = (await call("GET", `/work-orders/${wo.id}`)).json().lines as { name: string; qtyMilli: number }[];
    expect(lines.map((l) => [l.name, l.qtyMilli]).sort()).toEqual([["تركيب فرامل", qty(1)], ["طقم فرامل", qty(2)]]);
    // The cancelled invoice keeps its own lines for the record.
    expect((await call("GET", `/statements/${first.json().id}`)).json()).toMatchObject({ status: "cancelled", lines: [{}, {}] });

    // Fix: remove one brake kit, then invoice again with a new number.
    const brake = (await call("GET", `/work-orders/${wo.id}`)).json().lines.find((l: { name: string }) => l.name === "طقم فرامل");
    expect((await t.app.inject({ method: "PATCH", url: `/work-orders/${wo.id}/lines/${brake.id}`, headers: t.as(t.adminToken), payload: { qtyMilli: qty(1) } })).statusCode).toBe(200);
    expect(await stockOf(part.itemId)).toBe(qty(4));
    const second = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, payments: [{ methodId: "cash", amountPt: egp(1300) }] });
    expect(second.statusCode).toBe(201);
    expect(second.json().number).toBe(first.json().number + 1);
    expect(await balance(wo.customerId)).toBe(0);
  });

  it("a plain cancel still returns the parts and keeps the job closed", async () => {
    const part = await makeItem(t.db, { code: "CR-P2", name: "فلتر", type: "part", pricePt: egp(100) });
    await stockIn(t.db, part.variantId, 2, egp(50));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    await call("POST", `/work-orders/${wo.id}/lines`, { variantId: part.variantId, qtyMilli: qty(1) });
    const st = await call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, payments: [{ methodId: "cash", amountPt: egp(100) }] });
    await call("POST", `/statements/${st.json().id}/cancel`, { reason: "مكرر" });
    expect(await stockOf(part.itemId)).toBe(qty(2));
    const [w] = await t.db.select().from(workOrders).where(eq(workOrders.id, wo.id));
    expect(w.status).toBe("delivered");
  });
});
