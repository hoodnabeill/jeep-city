/** /sync/pull sends each user only what the same user may open online; the cursor is the same for everyone. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty } from "@jc/core";
import { customers } from "../src/db/schema";
import { makeItem, makeWorkOrder, setup } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
let wo: { id: string; customerId: string };
type Pull = { cursor: number; more: boolean; scope: string[]; rows: Record<string, Record<string, unknown>[]> };
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const pullAs = async (token: string) => (await call("GET", "/sync/pull?since=0", token)).json() as Pull;
beforeAll(async () => {
  t = await setup();
  wo = await makeWorkOrder(t.db, t.engineerId);
  await t.db.update(customers).set({ internalNotes: "secret internal note" }).where(eq(customers.id, wo.customerId));
  const labor = await makeItem(t.db, { code: "S5-PL", name: "صيانة", type: "labor", pricePt: egp(700) });
  await call("POST", `/work-orders/${wo.id}/lines`, t.adminToken, { variantId: labor.variantId, qtyMilli: qty(1) });
  expect((await call("POST", `/work-orders/${wo.id}/approvals`, t.adminToken, { newPt: egp(1234), approvedByName: "العميل", method: "phone" })).statusCode).toBe(201);
});
afterAll(async () => { await t.close(); });

const PRIVATE_USER = ["username", "permissions", "isOwner", "mustChangePassword", "instapayNumber", "priceHistoryLimit", "passwordHash"];

describe("pull by permission", () => {
  it("a user with no switches gets no customers, cars, jobs, lines, items or bills, and only names of users", async () => {
    const none = await userWith(t, []);
    expect((await call("GET", "/customers", none.token)).statusCode).toBe(403);
    const p = await pullAs(none.token);
    for (const k of ["customers", "vehicles", "odometerReadings", "workOrders", "docLines", "intakeMarks", "estimateApprovals", "items", "itemVariants", "stockLevels", "servicePackages", "packageLines", "statements", "payments"]) expect(p.rows[k], k).toEqual([]);
    expect(p.rows.users.length).toBeGreaterThan(0);
    for (const u of p.rows.users) for (const k of PRIVATE_USER) expect(u, k).not.toHaveProperty(k);
    expect(p.rows.users[0]).toHaveProperty("displayName");
    expect(p.rows.users[0]).toHaveProperty("active");
    expect(p.scope).not.toContain("customers");
    // the cursor does not depend on who pulls
    expect(p.cursor).toBe((await pullAs(t.adminToken)).cursor);
  });

  it("reception (no bill price) keeps customers and jobs but no estimate amounts, and no items without item.view", async () => {
    const rec = await userWith(t, ["workOrder.create", "workOrder.edit", "customer.manage"]);
    const p = await pullAs(rec.token);
    expect(p.rows.customers.find((c) => c.id === wo.customerId)?.internalNotes).toBe("secret internal note");
    expect(p.rows.workOrders.map((w) => w.id)).toContain(wo.id);
    const ap = p.rows.estimateApprovals.filter((a) => a.workOrderId === wo.id);
    expect(ap).toHaveLength(1);
    expect(ap[0].oldPt ?? null).toBeNull();
    expect(ap[0].newPt ?? null).toBeNull();
    expect(JSON.stringify(p.rows.estimateApprovals)).not.toContain(String(egp(1234)));
    expect(p.rows.items).toEqual([]);
    expect(p.rows.itemVariants).toEqual([]);
    expect(p.scope).toEqual(expect.arrayContaining(["customers", "workOrders", "estimateApprovals"]));
  });

  it("intake only keeps the customers and cars, without the internal notes", async () => {
    const intake = await userWith(t, ["workOrder.create"]);
    const p = await pullAs(intake.token);
    const c = p.rows.customers.find((x) => x.id === wo.customerId)!;
    expect(c.name).toBeTruthy();
    expect(c).not.toHaveProperty("internalNotes");
    expect(p.rows.workOrders).toEqual([]);
  });

  it("the engineer keeps the estimate amounts and the user names; settings.manage keeps the whole user rows", async () => {
    const eng = await pullAs(t.engineerToken);
    expect(eng.rows.estimateApprovals.find((a) => a.workOrderId === wo.id)?.newPt).toBe(egp(1234));
    for (const u of eng.rows.users) expect(u).not.toHaveProperty("permissions");
    const adm = await pullAs(t.adminToken);
    expect(adm.rows.users.some((u) => "permissions" in u && "username" in u)).toBe(true);
    expect(adm.rows.users.every((u) => !("passwordHash" in u))).toBe(true);
    expect(adm.scope).toContain("users.full");
  });
});
