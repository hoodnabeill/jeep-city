/** New-car model list per make: added once for everyone (case ignored); defaults kept. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CAR_MODELS } from "@jc/core";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });

describe("car models", () => {
  it("adds a model under Jeep once and keeps the defaults", async () => {
    const r = await call("POST", "/vehicles/models", t.engineerToken, { make: "Jeep", name: "  Grand  Cherokee WK2 " });
    expect(r.statusCode).toBe(200);
    expect(r.json().Jeep).toEqual([...DEFAULT_CAR_MODELS.Jeep, "Grand Cherokee WK2"]);
    expect(r.json().Dodge).toEqual(DEFAULT_CAR_MODELS.Dodge);
    const again = await call("POST", "/vehicles/models", t.adminToken, { make: "jeep", name: "grand cherokee wk2" });
    expect(again.json().Jeep).toHaveLength(DEFAULT_CAR_MODELS.Jeep.length + 1);
    expect((await call("GET", "/settings", t.engineerToken)).json()["vehicles.models"].Jeep).toContain("Grand Cherokee WK2");
    expect((await call("POST", "/vehicles/models", t.adminToken, { make: "Ford", name: "Ranger" })).json().Ford).toEqual(["Ranger"]);
    expect((await call("POST", "/vehicles/models", t.adminToken, { make: "Jeep", name: " " })).statusCode).toBe(422);
  });
});
