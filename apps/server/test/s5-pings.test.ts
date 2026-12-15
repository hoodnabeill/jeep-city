/** The «did this InstaPay arrive?» check belongs to the owners: an admin cannot see or stop it before the receiver answers. */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { pings, users } from "../src/db/schema";
import { setPushSender } from "../src/modules/pings";
import { makeItem, makeWorkOrder, setup } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); setPushSender(async () => 201); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });

describe("payment confirmation pings", () => {
  it("a non-owner admin cannot list or stop the owner's InstaPay check; the owner can", async () => {
    const owner = await userWith(t, null, { role: "admin", owner: true });
    await t.db.update(users).set({ instapayNumber: "01012345678" }).where(eq(users.id, owner.id));
    const labor = await makeItem(t.db, { code: "S5-PING", name: "صيانة", type: "labor", pricePt: egp(500) });
    const wo = await makeWorkOrder(t.db, t.engineerId);
    await call("POST", `/work-orders/${wo.id}/lines`, t.adminToken, { variantId: labor.variantId, qtyMilli: qty(1) });
    const st = await call("POST", "/statements", t.adminToken, { id: uuidv7(), workOrderId: wo.id, payments: [{ methodId: "instapay", amountPt: egp(500), reference: "01012345678", receiverId: owner.id }] });
    expect(st.statusCode).toBe(201);
    const [ask] = await t.db.select().from(pings).where(and(eq(pings.kind, "payment_confirm"), eq(pings.toUserId, owner.id)));
    expect(ask.endedAt).toBeNull();

    const listed = (await call("GET", "/pings", t.adminToken)).json().pings as { id: string }[];
    expect(listed.map((p) => p.id)).not.toContain(ask.id);
    const stop = await call("POST", `/pings/${ask.id}/stop`, t.adminToken);
    expect(stop.statusCode).toBe(403);
    const [still] = await t.db.select().from(pings).where(eq(pings.id, ask.id));
    expect(still.endedAt).toBeNull();

    // the owner sees it and may stop it
    expect(((await call("GET", "/pings", owner.token)).json().pings as { id: string }[]).map((p) => p.id)).toContain(ask.id);
    expect((await call("POST", `/pings/${ask.id}/stop`, owner.token)).statusCode).toBe(200);
  });

  it("an admin still stops the pings he sends himself", async () => {
    const p = await call("POST", "/pings", t.adminToken, { toUserId: t.engineerId, kind: "custom", message: "تعالى المكتب", everyMin: 5, maxSends: 3 });
    expect(p.statusCode).toBe(200);
    expect((await call("POST", `/pings/${p.json().id}/stop`, t.adminToken)).statusCode).toBe(200);
  });
});
