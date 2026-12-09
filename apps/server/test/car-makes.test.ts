/** New-car make list: reception adds a make once, for everyone; no duplicates. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CAR_MAKES } from "@jc/core";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });

describe("car makes", () => {
  it("adds a make to the shared list once and keeps the defaults", async () => {
    const r = await call("POST", "/vehicles/makes", t.engineerToken, { name: "  Toyota " });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual([...DEFAULT_CAR_MAKES, "Toyota"]);
    expect((await call("POST", "/vehicles/makes", t.adminToken, { name: "toyota" })).json()).toHaveLength(DEFAULT_CAR_MAKES.length + 1);
    expect((await call("GET", "/settings", t.engineerToken)).json()["vehicles.makes"]).toContain("Toyota");
    expect((await call("POST", "/vehicles/makes", t.adminToken, { name: " " })).statusCode).toBe(422);
  });
});
