/** Stress-test fixes, step 6: edit a car and move it to a new owner. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { searchKey, uuidv7 } from "@jc/core";
import { auditLog, customers, vehicles, workOrders } from "../src/db/schema";
import { makeCustomerCar, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const patch = (id: string, payload: unknown) => t.app.inject({ method: "PATCH", url: `/vehicles/${id}`, headers: t.as(t.adminToken), payload: payload as object });

describe("edit and move a car", () => {
  it("edits plate, chassis and color; refuses a chassis another car has", async () => {
    const a = await makeCustomerCar(t.db);
    await t.db.update(vehicles).set({ chassis: null }).where(eq(vehicles.id, a.vehicleId));
    expect((await patch(a.vehicleId, { plateType: "private", plateLetters: "س ص", plateDigits: "4321", color: "أسود", chassis: "1C4RJFAG5FC111222" })).statusCode).toBe(200);
    const [v] = await t.db.select().from(vehicles).where(eq(vehicles.id, a.vehicleId));
    expect(v).toMatchObject({ plateDigits: "4321", color: "أسود", chassis: "1C4RJFAG5FC111222" });
    const b = await makeCustomerCar(t.db); // its chassis is the fixture's
    const [bv] = await t.db.select().from(vehicles).where(eq(vehicles.id, b.vehicleId));
    expect((await patch(a.vehicleId, { chassis: bv.chassis })).statusCode).toBe(409);
    // Saving the car's own chassis again is fine.
    expect((await patch(b.vehicleId, { chassis: bv.chassis })).statusCode).toBe(200);
  });

  it("moves a car to a new owner, logged as a transfer; refused while it has an open job", async () => {
    const a = await makeCustomerCar(t.db);
    await t.db.update(vehicles).set({ chassis: null }).where(eq(vehicles.id, a.vehicleId));
    const buyer = uuidv7();
    await t.db.insert(customers).values({ id: buyer, name: "المشتري الجديد", nameKey: searchKey("المشتري الجديد") });
    const woId = uuidv7();
    await t.db.insert(workOrders).values({ id: woId, number: 88001, customerId: a.customerId, vehicleId: a.vehicleId, enteredAt: new Date(), odometerIn: 1 });
    const blocked = await patch(a.vehicleId, { customerId: buyer });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe("car_in_shop");
    await t.db.update(workOrders).set({ status: "delivered" }).where(eq(workOrders.id, woId));
    expect((await patch(a.vehicleId, { customerId: buyer })).statusCode).toBe(200);
    const [v] = await t.db.select().from(vehicles).where(eq(vehicles.id, a.vehicleId));
    expect(v.customerId).toBe(buyer);
    const logs = await t.db.select().from(auditLog).where(eq(auditLog.entityId, a.vehicleId));
    expect(logs.map((l) => l.action)).toContain("vehicle.transfer");
    expect((await patch(a.vehicleId, { customerId: uuidv7() })).statusCode).toBe(404);
  });
});
