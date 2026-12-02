/** Bill price: whoever bills still gets item prices in the line picker and on lines; nobody else gets them in /catalog or /sync/pull. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, roleDefaults } from "@jc/core";
import { users } from "../src/db/schema";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const setPerms = (permissions: string[] | null) => t.db.update(users).set({ permissions }).where(eq(users.id, t.engineerId));
const without = (...keys: string[]) => roleDefaults("engineer").filter((a) => !keys.includes(a));

describe("bill price", () => {
  it("an engineer without price.view but with billing switches still bills with prices", async () => {
    const part = await makeItem(t.db, { code: "PB-1", name: "فلتر فاتورة", type: "part", pricePt: egp(340) });
    await stockIn(t.db, part.variantId, 3, egp(200));
    const { id } = await makeWorkOrder(t.db, t.engineerId);
    await setPerms(without("price.view"));
    const hits = (await call("GET", "/catalog?q=PB-1", t.engineerToken)).json();
    expect(hits).toMatchObject([{ code: "PB-1", sellPricePt: egp(340) }]);
    expect((await call("POST", `/work-orders/${id}/lines`, t.engineerToken, { variantId: part.variantId, qtyMilli: qty(1) })).statusCode).toBe(201);
    expect((await call("GET", `/work-orders/${id}`, t.engineerToken)).json().lines).toMatchObject([{ code: "PB-1", unitPricePt: egp(340) }]);
    await setPerms(null);
  });

  it("a user without any bill-price switch gets no sellPricePt from /catalog or /sync/pull; an admin's pull keeps it", async () => {
    await makeItem(t.db, { code: "PB-2", name: "جوان فاتورة", type: "part", pricePt: egp(90) });
    await setPerms(without("price.view", "statement.create", "workOrder.edit", "stock.issue"));
    const hits = (await call("GET", "/catalog?q=PB-2", t.engineerToken)).json();
    expect(hits).toMatchObject([{ code: "PB-2" }]);
    expect("sellPricePt" in hits[0]).toBe(false);
    const rows = (await call("GET", "/sync/pull?since=0", t.engineerToken)).json().rows.itemVariants as object[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((v) => "sellPricePt" in v)).toBe(false);
    const admin = (await call("GET", "/sync/pull?since=0", t.adminToken)).json().rows.itemVariants as { sellPricePt?: number }[];
    expect(admin.length).toBe(rows.length);
    expect(admin.every((v) => typeof v.sellPricePt === "number")).toBe(true);
    await setPerms(null);
  });
});
