/** A job's estimate changes only through «موافقة العميل على التقدير» (estimate.approve), which records who approved it. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp } from "@jc/core";
import { makeWorkOrder, setup } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "PATCH" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });

describe("estimate", () => {
  it("PATCH cannot change the estimate around the approval record", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const rec = await userWith(t, ["workOrder.edit", "customer.manage"]);
    expect((await call("POST", `/work-orders/${wo.id}/approvals`, rec.token, { newPt: egp(999), approvedByName: "العميل", method: "phone" })).statusCode).toBe(403);
    for (const token of [rec.token, t.adminToken]) {
      const r = await call("PATCH", `/work-orders/${wo.id}`, token, { estimatePt: egp(999000) });
      expect(r.statusCode).toBe(422);
      expect(r.json().error.code).toBe("estimate_by_approval");
    }
    const job = (await call("GET", `/work-orders/${wo.id}`, t.adminToken)).json();
    expect(job.estimatePt).toBeNull();
    // the approval route still sets it, with its record
    expect((await call("POST", `/work-orders/${wo.id}/approvals`, t.adminToken, { newPt: egp(1500), approvedByName: "العميل", method: "phone" })).statusCode).toBe(201);
    const after = (await call("GET", `/work-orders/${wo.id}`, t.adminToken)).json();
    expect(after.estimatePt).toBe(egp(1500));
    expect(after.approvals).toHaveLength(1);
    // other header fields still save
    expect((await call("PATCH", `/work-orders/${wo.id}`, rec.token, { engineerNotes: "تمام" })).statusCode).toBe(200);
  });
});
