/** Web Push: the server only ever calls the browsers' push services over https, never a LAN or Docker address. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "@jc/core";
import { pushSubscriptions } from "../src/db/schema";
import { setPushSender } from "../src/modules/pings";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
const sent: string[] = [];
beforeAll(async () => {
  t = await setup();
  setPushSender(async (sub) => { sent.push(sub.endpoint); return 201; });
});
afterAll(async () => { await t.close(); });
const call = (method: "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const keys = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
const subscribe = (endpoint: string) => call("POST", "/push/subscribe", t.engineerToken, { endpoint, keys });

describe("push endpoints", () => {
  it("subscribe takes the addresses Chrome, Firefox, Safari and Edge give", async () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc:APA91b-x",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABx",
      "https://web.push.apple.com/QGx9oYz",
      "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB",
    ]) expect((await subscribe(endpoint)).statusCode, endpoint).toBe(200);
  });

  it("subscribe refuses LAN, loopback, plain http, odd ports, logins in the address and look-alike hosts", async () => {
    for (const endpoint of [
      "https://192.168.1.1/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://db:5432/x",
      "https://localhost/x",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://u:p@fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.com/fcm/send/abc",
      "https://evilpush.apple.com/x",
      "https://push.example/eng-phone",
    ]) {
      const r = await subscribe(endpoint);
      expect(r.statusCode, endpoint).toBe(422);
      expect(r.json().error.code, endpoint).toBe("push_endpoint");
    }
    const saved = (await t.db.select({ e: pushSubscriptions.endpoint }).from(pushSubscriptions)).map((x) => x.e);
    expect(saved.some((e) => /192\.168|127\.0|localhost|evil|example|db:|::1|^http:/.test(e))).toBe(false);
  });

  it("a stored address that is not a push service is never called, and is removed", async () => {
    const bad = "https://192.168.1.1:443/x";
    const good = "https://fcm.googleapis.com/fcm/send/admin-phone";
    for (const endpoint of [bad, good]) await t.db.insert(pushSubscriptions).values({ id: uuidv7(), userId: t.adminId, endpoint, p256dh: keys.p256dh, auth: keys.auth });
    const r = await call("POST", "/pings", t.adminToken, { toUserId: t.adminId, kind: "custom", message: "تجربة" });
    expect(r.statusCode).toBe(200);
    expect(sent).toContain(good);
    expect(sent).not.toContain(bad);
    expect((await t.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, bad))).length).toBe(0);
  });
});
