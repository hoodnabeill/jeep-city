/** InstaPay to a staff member: pick the receiver, they are asked to confirm, «موصلتش» alerts the recorder. */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { pings, users } from "../src/db/schema";
import { runDuePings, setPushSender } from "../src/modules/pings";
import { makeItem, makeWorkOrder, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); setPushSender(async () => 201); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown, token = t.adminToken) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });

async function invoice(payments: object[]) {
  const labor = await makeItem(t.db, { code: `IP-${uuidv7().slice(-6)}`, name: "صيانة", type: "labor", pricePt: egp(500) });
  const wo = await makeWorkOrder(t.db, t.engineerId);
  await call("POST", `/work-orders/${wo.id}/lines`, { variantId: labor.variantId, qtyMilli: qty(1) });
  return call("POST", "/statements", { id: uuidv7(), workOrderId: wo.id, payments });
}

describe("InstaPay receivers", () => {
  it("lists only people with an InstaPay number", async () => {
    expect((await call("GET", "/payment-receivers")).json()).toEqual([]);
    expect((await call("PATCH", `/users/${t.engineerId}`, { instapayNumber: "01012345678" })).statusCode).toBe(200);
    expect((await call("GET", "/payment-receivers")).json()).toEqual([{ id: t.engineerId, name: expect.any(String), number: "01012345678" }]);
  });

  it("asks the receiver, who confirms; the invoice shows it", async () => {
    const r = await invoice([{ methodId: "instapay", amountPt: egp(500), reference: "01012345678", receiverId: t.engineerId }]);
    expect(r.statusCode).toBe(201);
    await runDuePings(t.db, t.cfg);
    const mine = (await call("GET", "/pings/mine", undefined, t.engineerToken)).json();
    const ask = mine.find((p: { kind: string }) => p.kind === "payment_confirm");
    expect(ask.message).toContain("500");
    expect((await call("GET", `/statements/${r.json().id}`)).json().payments[0].confirm).toMatchObject({ state: "pending" });
    expect((await call("POST", `/pings/${ask.id}/answer`, { answer: "yes" }, t.engineerToken)).statusCode).toBe(200);
    expect((await call("GET", `/statements/${r.json().id}`)).json().payments[0].confirm).toMatchObject({ state: "confirmed" });
  });

  it("«موصلتش» alerts whoever recorded it", async () => {
    const r = await invoice([{ methodId: "instapay", amountPt: egp(500), reference: "01012345678", receiverId: t.engineerId }]);
    const [ask] = await t.db.select().from(pings).where(and(eq(pings.kind, "payment_confirm"), eq(pings.toUserId, t.engineerId))).orderBy(pings.createdAt).then((x) => x.slice(-1));
    await call("POST", `/pings/${ask.id}/answer`, { answer: "no" }, t.engineerToken);
    expect((await call("GET", `/statements/${r.json().id}`)).json().payments[0].confirm.state).toBe("denied");
    const toAdmin = await t.db.select().from(pings).where(and(eq(pings.toUserId, t.adminId), eq(pings.kind, "custom")));
    expect(toAdmin.at(-1)?.message).toContain("موصلتش");
  });

  it("picking yourself is already confirmed; someone who is not a receiver is refused", async () => {
    await t.db.update(users).set({ instapayNumber: "01198765432" }).where(eq(users.id, t.adminId));
    const r = await invoice([{ methodId: "instapay", amountPt: egp(500), reference: "01198765432", receiverId: t.adminId }]);
    expect((await call("GET", `/statements/${r.json().id}`)).json().payments[0].confirm.state).toBe("confirmed");
    await t.db.update(users).set({ instapayNumber: null }).where(eq(users.id, t.engineerId));
    expect((await invoice([{ methodId: "instapay", amountPt: egp(500), reference: "x", receiverId: t.engineerId }])).statusCode).toBe(422);
  });
});
