/** Stress-test fixes, step 4: a big jump asks first, absurd readings are refused, and admin can correct a typo. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "@jc/core";
import { makeCustomerCar, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "POST" | "PATCH", url: string, payload: unknown, token = t.engineerToken) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const newJob = (vehicleId: string, km: number, extra: object = {}, token?: string) => call("POST", "/work-orders", { id: uuidv7(), vehicleId, odometerIn: km, complaint: "عداد", allowSecond: true, ...extra }, token);

describe("odometer guard", () => {
  it("refuses absurd readings and asks before a jump over 100,000 km", async () => {
    const { vehicleId } = await makeCustomerCar(t.db);
    expect((await newJob(vehicleId, 2_000_001)).statusCode).toBe(422);
    expect((await newJob(vehicleId, 50_000)).statusCode).toBe(201);
    const jump = await newJob(vehicleId, 160_000);
    expect(jump.statusCode).toBe(422);
    expect(jump.json().error).toMatchObject({ code: "odometer_jump", details: { previousKm: 50_000, differenceKm: 110_000 } });
    expect((await newJob(vehicleId, 160_000, { odometerConfirm: true })).statusCode).toBe(201);
    expect((await newJob(vehicleId, 170_000)).statusCode).toBe(201); // a normal step needs nothing
  });

  it("admin corrects a typo, and the car is usable again for engineers", async () => {
    const { vehicleId } = await makeCustomerCar(t.db);
    const typo = await newJob(vehicleId, 1_900_000, { odometerConfirm: true });
    expect(typo.statusCode).toBe(201);
    expect((await newJob(vehicleId, 60_000)).json().error.code).toBe("odometer_lower");
    expect((await call("PATCH", `/work-orders/${typo.json().id}/odometer`, { km: 59_000, reason: "غلطة كتابة" })).statusCode).toBe(403);
    const fix = await call("PATCH", `/work-orders/${typo.json().id}/odometer`, { km: 59_000, reason: "غلطة كتابة" }, t.adminToken);
    expect(fix.statusCode).toBe(200);
    expect(fix.json().odometerIn).toBe(59_000);
    expect((await newJob(vehicleId, 60_000)).statusCode).toBe(201);
  });
});
