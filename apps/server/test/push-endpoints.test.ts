/** Web Push: the server only ever calls the browsers' push services over https, never a LAN or Docker address. */
import { parse as legacyParse } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "@jc/core";
import { pushSubscriptions } from "../src/db/schema";
import { setPushSender } from "../src/modules/pings";
import { isPushEndpoint } from "../src/modules/push-endpoint";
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
      // web-push opens the socket with Node's old url.parse(), which ends the host at these characters while
      // new URL() keeps them: the address looks like Apple/Microsoft but the request goes to the LAN or Docker host.
      "https://127.0.0.1;.push.apple.com/x",
      "https://db'.notify.windows.com/x",
      "https://192.168.1.1{.push.apple.com/admin",
      "https://10.0.0.1}.push.apple.com/x",
      "https://10.0.0.1`.push.apple.com/x",
      "https://10.0.0.1\".push.apple.com/x",
      "https://127.0.0.1\\.push.apple.com/x",
      "https://fcm.googleapis.com\\@127.0.0.1/x",
      "https://a!b.push.apple.com/x",
      "https://fcm.googleapis.com./x",
    ]) {
      const r = await subscribe(endpoint);
      expect(r.statusCode, endpoint).toBe(422);
      expect(r.json().error.code, endpoint).toBe("push_endpoint");
    }
    const saved = (await t.db.select({ e: pushSubscriptions.endpoint }).from(pushSubscriptions)).map((x) => x.e);
    expect(saved.some((e) => /192\.168|127\.0|localhost|evil|example|db:|::1|^http:/.test(e))).toBe(false);
  });

  it("an accepted address names the same host for both URL parsers", () => {
    const tries = ["https://fcm.googleapis.com/fcm/send/abc:APA91b-x", "https://web.push.apple.com/QGx9oYz",
      "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2b=", "https://updates.push.services.mozilla.com/wpush/v2/gAAAAABx"];
    for (const c of ";'{}`\"\t\\!$&()*+,=~_|^<>[]%@:# ") tries.push(`https://10.0.0.1${c}.push.apple.com/x`, `https://fcm.googleapis.com${c}x/y`);
    let ok = 0;
    for (const e of tries) {
      if (!isPushEndpoint(e)) continue;
      ok++;
      expect(legacyParse(e).hostname, e).toBe(new URL(e).hostname);
      expect(legacyParse(e).port, e).toBe(null);
    }
    expect(ok).toBeGreaterThanOrEqual(4);
    // zod's z.url() drops a tab before the route sees it (the host then really is under push.apple.com). A row saved
    // with a tab or other control character in it is still refused: only plain printable text is ever sent.
    expect(isPushEndpoint("https://127.0.0.1\t.push.apple.com/x")).toBe(false);
  });

  it("a stored address that fools the old URL parser is never called, and is removed", async () => {
    const bad = "https://127.0.0.1;.push.apple.com/stored";
    const good = "https://fcm.googleapis.com/fcm/send/admin-phone-2";
    for (const endpoint of [bad, good]) await t.db.insert(pushSubscriptions).values({ id: uuidv7(), userId: t.adminId, endpoint, p256dh: keys.p256dh, auth: keys.auth });
    sent.length = 0;
    const r = await call("POST", "/pings", t.adminToken, { toUserId: t.adminId, kind: "custom", message: "تجربة" });
    expect(r.statusCode).toBe(200);
    expect(sent).toContain(good);
    expect(sent).not.toContain(bad);
    expect((await t.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, bad))).length).toBe(0);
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
