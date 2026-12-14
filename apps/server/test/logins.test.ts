import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createUser } from "../src/bootstrap";
import { uuidv7 } from "@jc/core";
import { auditLog, pushSubscriptions, users } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

// Each scenario gets its own users: logins are limited to 5 a minute per username.
const newUser = async (username: string, role: "admin" | "engineer" = "engineer") => {
  const u = { username, displayName: username, role, password: "user-pass-1234" };
  return { ...u, id: await createUser(t.db, u) };
};
const loginOn = async (u: { username: string; password: string }, deviceId: string, ua: string, ip = "10.9.0.1") => {
  const r = await t.app.inject({ method: "POST", url: "/auth/login", payload: { username: u.username, password: u.password, deviceId }, headers: { "user-agent": ua }, remoteAddress: ip });
  expect(r.statusCode).toBe(200);
  return r.json() as { accessToken: string; refreshToken: string };
};
const get = (token: string, url: string) => t.app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
const post = (token: string, url: string, payload: object = {}) => t.app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${token}` } });
const refresh = (refreshToken: string, ua = "x") => t.app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken }, headers: { "user-agent": ua } });
type Login = { id: string; deviceId: string; ip: string; userAgent: string; current: boolean; signedInAt: string; lastSeenAt: string };

describe("logins screen", () => {
  it("lists each device once, with where it logged in from, and marks this one", async () => {
    const u = await newUser("devs1");
    const phone = await loginOn(u, "pc-phone", "Mozilla/5.0 (Linux; Android 14) wv", "10.9.1.1");
    const pc = await loginOn(u, "pc-desk", "Mozilla/5.0 (Windows NT 10.0) Edg/131", "10.9.1.2");
    // A refresh adds a row to the same login: still one entry, last seen moves on.
    const r = await refresh(phone.refreshToken, "Mozilla/5.0 (Linux; Android 14) wv");
    expect(r.statusCode).toBe(200);
    const list = (await get(pc.accessToken, "/auth/sessions")).json() as Login[];
    expect(list).toHaveLength(2);
    expect(list.find((x) => x.deviceId === "pc-desk")).toMatchObject({ current: true, ip: "10.9.1.2" });
    expect(list.find((x) => x.deviceId === "pc-phone")).toMatchObject({ current: false, userAgent: expect.stringContaining("Android") });
  });

  it("ending a login cuts that device off at once, not when its 15-minute token runs out", async () => {
    const u = await newUser("devs2");
    const a = await loginOn(u, "pc-a", "ua-a");
    const b = await loginOn(u, "pc-b", "ua-b");
    expect((await get(b.accessToken, "/auth/me")).statusCode).toBe(200);
    const other = ((await get(a.accessToken, "/auth/sessions")).json() as Login[]).find((x) => !x.current)!;
    expect((await post(a.accessToken, `/auth/sessions/${other.id}/end`)).statusCode).toBe(200);
    expect((await get(b.accessToken, "/auth/me")).statusCode).toBe(401);
    // Its refresh token is dead too, and that is not reported as a stolen token.
    expect((await refresh(b.refreshToken)).statusCode).toBe(401);
    const reuse = await t.db.select().from(auditLog).where(eq(auditLog.action, "auth.refresh_reuse"));
    expect(reuse.filter((x) => x.userId === u.id)).toHaveLength(0);
    // This device still works and the list shows one login.
    expect((await get(a.accessToken, "/auth/me")).statusCode).toBe(200);
    expect((await get(a.accessToken, "/auth/sessions")).json()).toHaveLength(1);
  });

  it("a device that was logged out stops getting the account's notifications; the device still logged in keeps them", async () => {
    const u = await newUser("devs9");
    const a = await loginOn(u, "pc-keep", "ua");
    await loginOn(u, "pc-gone", "ua");
    for (const deviceId of ["pc-keep", "pc-gone"]) {
      await t.db.insert(pushSubscriptions).values({ id: uuidv7(), userId: u.id, endpoint: `https://push.example/${deviceId}`, p256dh: "k", auth: "a", deviceId });
    }
    expect((await post(a.accessToken, "/auth/sessions/end-others")).json()).toEqual({ ended: 1 });
    const left = await t.db.select({ deviceId: pushSubscriptions.deviceId }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, u.id));
    expect(left.map((x) => x.deviceId)).toEqual(["pc-keep"]);
  });

  it("a normal refresh keeps the old access token working while the new one is on its way", async () => {
    const u = await newUser("devs3");
    const a = await loginOn(u, "pc-a", "ua");
    expect((await refresh(a.refreshToken)).statusCode).toBe(200);
    expect((await get(a.accessToken, "/auth/me")).statusCode).toBe(200);
  });

  it("logout everywhere else keeps this device", async () => {
    const u = await newUser("devs4");
    const a = await loginOn(u, "pc-a", "ua");
    const b = await loginOn(u, "pc-b", "ua");
    const c = await loginOn(u, "pc-c", "ua");
    expect((await post(a.accessToken, "/auth/sessions/end-others")).json()).toEqual({ ended: 2 });
    expect((await get(a.accessToken, "/auth/me")).statusCode).toBe(200);
    expect((await get(b.accessToken, "/auth/me")).statusCode).toBe(401);
    expect((await get(c.accessToken, "/auth/me")).statusCode).toBe(401);
  });

  it("an engineer cannot see or end someone else's logins", async () => {
    const eng = await newUser("devs5");
    const victim = await newUser("devs6");
    const e = await loginOn(eng, "pc-e", "ua");
    const v = await loginOn(victim, "pc-v", "ua");
    expect((await get(e.accessToken, `/auth/sessions?userId=${victim.id}`)).statusCode).toBe(403);
    expect((await get(e.accessToken, `/auth/logins?userId=${victim.id}`)).statusCode).toBe(403);
    const theirs = ((await get(v.accessToken, "/auth/sessions")).json() as Login[])[0];
    expect((await post(e.accessToken, `/auth/sessions/${theirs.id}/end`)).statusCode).toBe(403);
    expect((await post(e.accessToken, "/auth/sessions/end-others", { userId: victim.id })).statusCode).toBe(403);
    expect((await get(v.accessToken, "/auth/me")).statusCode).toBe(200);
  });

  it("an admin sees an engineer's logins and attempts, and can log them out; an owner's logins stay the owner's", async () => {
    const eng = await newUser("devs7");
    const e = await loginOn(eng, "pc-e", "Mozilla/5.0 (iPhone)");
    await t.app.inject({ method: "POST", url: "/auth/login", payload: { username: eng.username, password: "wrong" }, headers: { "user-agent": "bad-ua" }, remoteAddress: "10.9.9.9" });
    const list = (await get(t.adminToken, `/auth/sessions?userId=${eng.id}`)).json() as Login[];
    expect(list).toHaveLength(1);
    const history = (await get(t.adminToken, `/auth/logins?userId=${eng.id}`)).json() as { action: string; ip: string; userAgent: string }[];
    expect(history.map((h) => h.action)).toEqual(["auth.login_failed", "auth.login"]);
    expect(history[0]).toMatchObject({ ip: "10.9.9.9", userAgent: "bad-ua" });
    expect((await post(t.adminToken, "/auth/sessions/end-others", { userId: eng.id })).json()).toEqual({ ended: 1 });
    expect((await get(e.accessToken, "/auth/me")).statusCode).toBe(401);
    const after = (await get(t.adminToken, `/auth/logins?userId=${eng.id}`)).json() as { action: string; by: string }[];
    expect(after[0]).toMatchObject({ action: "auth.session_end", by: "أحمد الطنطاوي" });

    const owner = await newUser("devs8", "admin");
    await t.db.update(users).set({ isOwner: true }).where(eq(users.id, owner.id));
    expect((await get(t.adminToken, `/auth/sessions?userId=${owner.id}`)).statusCode).toBe(403);
  });
});
