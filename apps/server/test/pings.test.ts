/** Pings: admin pings an engineer, it repeats until acked / stopped / the car is registered; Web Push reaches subscribed devices. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { pings, pushSubscriptions } from "../src/db/schema";
import { runDuePings, setPushSender, type PushPayload } from "../src/modules/pings";
import { makeWorkOrder, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
const sent: { endpoint: string; payload: PushPayload }[] = [];
beforeAll(async () => {
  t = await setup();
  setPushSender(async (sub, payload) => { sent.push({ endpoint: sub.endpoint, payload }); return sub.endpoint.endsWith("/gone") ? 410 : 201; });
});
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const later = (min: number) => new Date(Date.now() + min * 60_000);
const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } });

describe("pings", () => {
  it("only ping.send may ping; the person sees it, gets push, and acks it", async () => {
    expect((await call("POST", "/pings", t.engineerToken, { toUserId: t.adminId, kind: "register_car" })).statusCode).toBe(403);
    expect((await call("POST", "/push/subscribe", t.engineerToken, sub("https://fcm.googleapis.com/fcm/send/eng-phone"))).statusCode).toBe(200);
    expect((await call("POST", "/push/subscribe", t.engineerToken, sub("https://fcm.googleapis.com/fcm/send/gone"))).statusCode).toBe(200);

    const r = await call("POST", "/pings", t.adminToken, { toUserId: t.engineerId, kind: "register_car", everyMin: 2 });
    expect(r.statusCode).toBe(200);
    const id = r.json().id as string;
    expect(sent.filter((s) => s.payload.tag === `ping-${id}`).map((s) => s.endpoint).sort()).toEqual(["https://fcm.googleapis.com/fcm/send/eng-phone", "https://fcm.googleapis.com/fcm/send/gone"]);
    expect(sent[0].payload.url).toBe("/#/intake");
    // A 410 from the push service removes that dead device.
    expect((await t.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, "https://fcm.googleapis.com/fcm/send/gone"))).length).toBe(0);

    const mine = (await call("GET", "/pings/mine", t.engineerToken)).json() as { id: string; message: string }[];
    expect(mine.map((m) => m.id)).toEqual([id]);
    expect(mine[0].message).toContain("سجّل العربية");

    // Not due yet: nothing new. Two minutes later: sent again.
    const before = sent.length;
    await runDuePings(t.db, t.cfg, later(0.5));
    expect(sent.length).toBe(before);
    await runDuePings(t.db, t.cfg, later(2));
    expect(sent.length).toBe(before + 1);

    expect((await call("POST", `/pings/${id}/ack`, t.adminToken)).statusCode).toBe(404); // only the person acks
    expect((await call("POST", `/pings/${id}/ack`, t.engineerToken)).statusCode).toBe(200);
    expect((await call("GET", "/pings/mine", t.engineerToken)).json()).toEqual([]);
    await runDuePings(t.db, t.cfg, later(10));
    expect(sent.length).toBe(before + 1);
  });

  it("register_car ends by itself when the person opens a work order; custom needs a message; stop and max sends end it", async () => {
    expect((await call("POST", "/pings", t.adminToken, { toUserId: t.engineerId, kind: "custom" })).statusCode).toBe(422);
    const car = (await call("POST", "/pings", t.adminToken, { toUserId: t.engineerId, kind: "register_car" })).json().id as string;
    await makeWorkOrder(t.db, t.engineerId);
    await runDuePings(t.db, t.cfg, later(5));
    expect((await t.db.select().from(pings).where(eq(pings.id, car)))[0].endReason).toBe("done");

    const stop = (await call("POST", "/pings", t.adminToken, { toUserId: t.engineerId, kind: "custom", message: "كلّم العميل" })).json().id as string;
    expect((await call("POST", `/pings/${stop}/stop`, t.adminToken)).statusCode).toBe(200);
    expect((await t.db.select().from(pings).where(eq(pings.id, stop)))[0].endReason).toBe("stopped");

    const max = (await call("POST", "/pings", t.adminToken, { toUserId: t.engineerId, kind: "custom", message: "تعالى المكتب", everyMin: 1, maxSends: 2 })).json().id as string;
    await runDuePings(t.db, t.cfg, later(1)); // second send
    await runDuePings(t.db, t.cfg, later(2)); // ran out
    const [m] = await t.db.select().from(pings).where(eq(pings.id, max));
    expect([m.sentCount, m.endReason]).toEqual([2, "expired"]);

    const list = (await call("GET", "/pings", t.adminToken)).json() as { pings: { id: string; toName: string }[]; pushDevices: Record<string, number> };
    expect(list.pings.length).toBeGreaterThanOrEqual(4);
    expect(list.pushDevices[t.engineerId]).toBe(1);
  });
});
