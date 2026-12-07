import { eq } from "drizzle-orm";
import { uuidv7, egp } from "@jc/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bonuses, workOrders } from "../src/db/schema";
import { makeWorkOrder, setup } from "./helpers";

// 21:30Z on 10 March is 23:30 in Cairo (+02), still the 10th; the old UTC-day filter put it on the wrong side.
const AT = "2026-03-10T21:30:00Z";
let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

describe("date filters use the Cairo calendar day", () => {
  it("work orders, expenses and bonuses at 21:30Z on the 10th belong to the 10th", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    await t.db.update(workOrders).set({ enteredAt: new Date(AT) }).where(eq(workOrders.id, wo.id));
    const cat = (await t.app.inject({ method: "POST", url: "/expense-categories", headers: t.as(t.adminToken), payload: { name: "بنزين" } })).json().id;
    const exp = (await t.app.inject({ method: "POST", url: "/expenses", headers: t.as(t.adminToken), payload: { categoryId: cat, amountPt: egp(10), spentAt: AT } })).json().id;
    const bonus = uuidv7();
    await t.db.insert(bonuses).values({ id: bonus, userId: t.engineerId, amountPt: egp(5), givenAt: new Date(AT), reason: "حافز", createdBy: t.adminId });

    const get = async (url: string) => (await t.app.inject({ method: "GET", url, headers: t.as(t.adminToken) })).json();
    for (const [day, found] of [["2026-03-10", true], ["2026-03-11", false]] as const) {
      const q = `from=${day}&to=${day}`;
      expect((await get(`/work-orders?${q}`)).some((r: { id: string }) => r.id === wo.id)).toBe(found);
      expect((await get(`/expenses?${q}`)).some((r: { e: { id: string } }) => r.e.id === exp)).toBe(found);
      expect((await get(`/bonuses?${q}`)).rows.some((r: { id: string }) => r.id === bonus)).toBe(found);
    }
    // One-sided ranges still work.
    expect((await get("/expenses?from=2026-03-10")).length).toBe(1);
    expect((await get("/expenses?to=2026-03-09")).length).toBe(0);
  });
});
