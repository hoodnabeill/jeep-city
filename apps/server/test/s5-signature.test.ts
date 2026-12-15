/** The customer's signature on a Job Card: only reception signs, only on an open job, and never with another job's file. */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "@jc/core";
import { workOrders } from "../src/db/schema";
import { makeCustomerCar, makeWorkOrder, setup } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
// Numbers apart from the series, so POST /work-orders takes the next number freely.
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("customer signature", () => {
  it("a user with no work-order switch can neither sign nor read the signature", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId, 70001);
    const none = await userWith(t, []);
    expect((await call("POST", `/work-orders/${wo.id}/signature`, none.token, { dataUrl: png })).statusCode).toBe(403);
    expect((await call("GET", `/work-orders/${wo.id}/signature`, none.token)).statusCode).toBe(403);
    expect((await call("GET", `/work-orders/${wo.id}/photos`, none.token)).statusCode).toBe(403);
    // intake (create only) signs right after receiving the car
    const intake = await userWith(t, ["workOrder.create"]);
    expect((await call("POST", `/work-orders/${wo.id}/signature`, intake.token, { dataUrl: png })).statusCode).toBe(201);
  });

  it("a delivered job's signature cannot be replaced", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId, 70002);
    expect((await call("POST", `/work-orders/${wo.id}/signature`, t.engineerToken, { dataUrl: png })).statusCode).toBe(201);
    const [before] = await t.db.select({ f: workOrders.signatureFileId }).from(workOrders).where(eq(workOrders.id, wo.id));
    await t.db.execute(sql`update work_orders set status = 'delivered' where id = ${wo.id}`);
    const r = await call("POST", `/work-orders/${wo.id}/signature`, t.adminToken, { dataUrl: png });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("work_order_closed");
    const [after] = await t.db.select({ f: workOrders.signatureFileId }).from(workOrders).where(eq(workOrders.id, wo.id));
    expect(after.f).toBe(before.f);
  });

  it("a new job cannot carry another job's signature file", async () => {
    const first = await makeWorkOrder(t.db, t.engineerId, 70003);
    const fileId = (await call("POST", `/work-orders/${first.id}/signature`, t.engineerToken, { dataUrl: png })).json().fileId;
    const { vehicleId } = await makeCustomerCar(t.db);
    const id = uuidv7();
    const r = await call("POST", "/work-orders", t.engineerToken, { id, vehicleId, odometerIn: 1000, signatureFileId: fileId });
    expect(r.statusCode).toBe(201);
    expect((await call("GET", `/work-orders/${id}/signature`, t.engineerToken)).json().dataUrl).toBeNull();
  });
});
