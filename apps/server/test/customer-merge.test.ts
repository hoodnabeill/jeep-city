/** Stress-test fixes, step 7: merge two files of the same customer. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { customers, vehicles, workOrders } from "../src/db/schema";
import { customerBalancePt } from "../src/modules/ledger";
import { makeItem, makeWorkOrder, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (url: string, payload: unknown, token = t.adminToken) => t.app.inject({ method: "POST", url, headers: t.as(token), payload: payload as object });

describe("merge customers", () => {
  it("moves cars, jobs, invoices and debt; fills blanks; archives the other file", async () => {
    const labor = await makeItem(t.db, { code: "MG-L", name: "كشف", type: "labor", pricePt: egp(400) });
    const dupe = await makeWorkOrder(t.db, t.engineerId, 66001); // the duplicate file, with a car and a job
    await t.db.update(customers).set({ address: "التجمع" }).where(eq(customers.id, dupe.customerId));
    await call(`/work-orders/${dupe.id}/lines`, { variantId: labor.variantId, qtyMilli: qty(1) });
    const st = await call("/statements", { id: uuidv7(), workOrderId: dupe.id, payments: [{ methodId: "credit", amountPt: egp(400) }] });
    expect(st.statusCode).toBe(201);
    const keep = await call("/customers", { name: "نفس العميل", mobile: "01005556677" });

    expect((await call(`/customers/${keep.json().id}/merge`, { fromId: dupe.customerId, reason: "ملف مكرر" }, t.engineerToken)).statusCode).toBe(403);
    const r = await call(`/customers/${keep.json().id}/merge`, { fromId: dupe.customerId, reason: "ملف مكرر" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ moved: { vehicles: 1, workOrders: 1, statements: 1 }, balancePt: egp(400) });

    const [car] = await t.db.select().from(vehicles).where(eq(vehicles.id, dupe.vehicleId));
    expect(car.customerId).toBe(keep.json().id);
    const [wo] = await t.db.select().from(workOrders).where(eq(workOrders.id, dupe.id));
    expect(wo.customerId).toBe(keep.json().id);
    expect(await customerBalancePt(t.db, keep.json().id)).toBe(egp(400));
    expect(await customerBalancePt(t.db, dupe.customerId)).toBe(0);
    const [kept] = await t.db.select().from(customers).where(eq(customers.id, keep.json().id));
    expect(kept).toMatchObject({ mobile: "01005556677", address: "التجمع" });
    const [gone] = await t.db.select().from(customers).where(eq(customers.id, dupe.customerId));
    expect(gone.archivedAt).not.toBeNull();
    // The archived file is no longer found, and can't be merged again.
    expect((await t.app.inject({ method: "GET", url: "/customers?q=01002345678", headers: t.as(t.adminToken) })).json().rows.map((x: { id: string }) => x.id)).not.toContain(dupe.customerId);
    expect((await call(`/customers/${keep.json().id}/merge`, { fromId: dupe.customerId, reason: "تاني" })).statusCode).toBe(404);
    expect((await call(`/customers/${keep.json().id}/merge`, { fromId: keep.json().id, reason: "نفسه" })).statusCode).toBe(422);
  });
});
