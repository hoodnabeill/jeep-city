/** «تقارير الحالة» (conditionReport.manage): only users with the switch write a report, and only while the job is open. */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roleDefaults } from "@jc/core";
import { makeWorkOrder, setup } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "PUT", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const body = { summary: "تشخيص", items: [{ system: "ملاحظات إضافية", item: "صوت خبط", status: "urgent" }] };

describe("condition report permission", () => {
  it("a user without the switch cannot write or rewrite a report", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const none = await userWith(t, []);
    const noSwitch = await userWith(t, roleDefaults("engineer").filter((a) => a !== "conditionReport.manage"));
    expect((await call("PUT", `/work-orders/${wo.id}/condition`, none.token, body)).statusCode).toBe(403);
    expect((await call("PUT", `/work-orders/${wo.id}/condition`, noSwitch.token, body)).statusCode).toBe(403);
    // the engineer with the default switches still writes it, and a job user without the switch can still read it
    expect((await call("PUT", `/work-orders/${wo.id}/condition`, t.engineerToken, body)).statusCode).toBe(200);
    const read = await call("GET", `/work-orders/${wo.id}/condition`, noSwitch.token);
    expect(read.statusCode).toBe(200);
    expect(read.json().summary).toBe("تشخيص");
    // a user with no job switches cannot read the engineer's findings either
    expect((await call("GET", `/work-orders/${wo.id}/condition`, none.token)).statusCode).toBe(403);
    const writerOnly = await userWith(t, ["conditionReport.manage"]);
    expect((await call("GET", `/work-orders/${wo.id}/condition`, writerOnly.token)).statusCode).toBe(200);
  });

  it("a delivered or closed job's report cannot be changed", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    expect((await call("PUT", `/work-orders/${wo.id}/condition`, t.engineerToken, body)).statusCode).toBe(200);
    for (const status of ["delivered", "closed"]) {
      await t.db.execute(sql`update work_orders set status = ${status} where id = ${wo.id}`);
      const r = await call("PUT", `/work-orders/${wo.id}/condition`, t.adminToken, { ...body, summary: "اتغير بعد التسليم" });
      expect(r.statusCode).toBe(409);
      expect(r.json().error.code).toBe("work_order_closed");
    }
    expect((await call("GET", `/work-orders/${wo.id}/condition`, t.adminToken)).json().summary).toBe("تشخيص");
  });
});
