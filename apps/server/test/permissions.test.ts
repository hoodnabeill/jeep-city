/** Per-user permission switches: a user's own list overrides the role, live on the next request. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, roleDefaults } from "@jc/core";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "PATCH" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const setPerms = (permissions: string[] | null) => call("PATCH", `/users/${t.engineerId}`, t.adminToken, { permissions });

describe("per-user permissions", () => {
  it("a trusted engineer can be given cost prices without becoming an admin", async () => {
    const part = await makeItem(t.db, { code: "PP-1", name: "قطعة تكلفة", type: "part", pricePt: egp(100) });
    await stockIn(t.db, part.variantId, 2, egp(60));
    expect((await call("GET", `/stock/${part.variantId}`, t.engineerToken)).json().avgCostPt).toBeUndefined();
    expect((await setPerms([...roleDefaults("engineer"), "cost.view"])).statusCode).toBe(200);
    expect((await call("GET", `/stock/${part.variantId}`, t.engineerToken)).json().avgCostPt).toBe(egp(60));
    expect((await call("GET", "/reports/debts?from=2026-01-01&to=2026-12-31", t.engineerToken)).statusCode).toBe(403);
  });

  it("a switched-off default is refused by the server, and null restores the role defaults", async () => {
    const { customerId } = await makeWorkOrder(t.db, t.engineerId);
    await setPerms(roleDefaults("engineer").filter((a) => a !== "customer.manage"));
    expect((await call("PATCH", `/customers/${customerId}`, t.engineerToken, { notes: "x" })).statusCode).toBe(403);
    await setPerms(null);
    expect((await call("PATCH", `/customers/${customerId}`, t.engineerToken, { notes: "x" })).statusCode).toBe(200);
  });

  it("labor.free lets an engineer add a typed labor line with its price, but not a free part", async () => {
    const { id } = await makeWorkOrder(t.db, t.engineerId);
    const labor = { category: "labor", name: "ضبط زوايا", unitPricePt: egp(250), qtyMilli: 1000 };
    expect((await call("POST", `/work-orders/${id}/lines`, t.engineerToken, labor)).statusCode).toBe(403);
    await setPerms([...roleDefaults("engineer"), "labor.free"]);
    expect((await call("POST", `/work-orders/${id}/lines`, t.engineerToken, labor)).statusCode).toBe(201);
    expect((await call("POST", `/work-orders/${id}/lines`, t.engineerToken, { ...labor, category: "part" })).statusCode).toBe(403);
    expect((await call("GET", `/work-orders/${id}`, t.engineerToken)).json().lines).toMatchObject([{ category: "labor", name: "ضبط زوايا", unitPricePt: egp(250) }]);
    await setPerms(null);
  });

  it("a user manager cannot take user management away from themself", async () => {
    // An engineer trusted with user management (an admin account is only an owner's to change).
    const manager = [...roleDefaults("engineer"), "settings.manage"];
    expect((await setPerms(manager)).statusCode).toBe(200);
    const r = await call("PATCH", `/users/${t.engineerId}`, t.engineerToken, { permissions: roleDefaults("engineer") });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe("self_lockout");
    expect((await call("PATCH", `/users/${t.engineerId}`, t.engineerToken, { permissions: ["nope.fake"] })).statusCode).toBe(422);
    await setPerms(null);
  });
});
