import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { createUser } from "../src/bootstrap";
import { auditLog, sessions, users } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

const PW = "user-pass-1234";
const newUser = async (username: string) => ({ username, password: PW, id: await createUser(t.db, { username, displayName: username, role: "engineer", password: PW }) });
/** The nginx container on the compose network: the only peer whose X-Forwarded-For is believed. */
const NGINX = "172.18.0.5";
const login = (username: string, password: string, o: { ip?: string; xff?: string; deviceId?: string } = {}) =>
  t.app.inject({
    method: "POST", url: "/auth/login", payload: { username, password, ...(o.deviceId ? { deviceId: o.deviceId } : {}) },
    remoteAddress: o.xff ? NGINX : o.ip ?? "198.51.100.1", headers: o.xff ? { "x-forwarded-for": o.xff } : {},
  });
const lastLoginIp = async (userId: string) =>
  (await t.db.select({ ip: auditLog.ip }).from(auditLog).where(and(eq(auditLog.userId, userId), eq(auditLog.action, "auth.login"))).orderBy(desc(auditLog.at)).limit(1))[0]?.ip;

describe("client address (X-Forwarded-For)", () => {
  it("a client talking to the API directly cannot choose its address", async () => {
    const u = await newUser("xff1");
    const r = await t.app.inject({ method: "POST", url: "/auth/login", payload: { username: u.username, password: PW }, remoteAddress: "203.0.113.9", headers: { "x-forwarded-for": "6.6.6.6" } });
    expect(r.statusCode).toBe(200);
    expect(await lastLoginIp(u.id)).toBe("203.0.113.9");
  });

  it("behind nginx only the address nginx wrote counts, not one the client put first", async () => {
    const u = await newUser("xff2");
    expect((await login(u.username, PW, { xff: "6.6.6.6, 198.51.100.7" })).statusCode).toBe(200);
    expect(await lastLoginIp(u.id)).toBe("198.51.100.7");
    const [s] = await t.db.select({ ip: sessions.ip }).from(sessions).where(eq(sessions.userId, u.id));
    expect(s.ip).toBe("198.51.100.7");
  });
});

describe("login limits", () => {
  it("wrong passwords from someone else do not lock the real user out of their own device", async () => {
    const u = await newUser("victim1");
    expect((await login(u.username, PW, { xff: "198.51.100.20", deviceId: "pc-victim" })).statusCode).toBe(200);
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await login(u.username, "wrong", { xff: "198.51.100.66" })).statusCode);
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(codes.slice(5)).toEqual([429, 429]);
    // The real user, on their own device and address, still gets in.
    expect((await login(u.username, PW, { xff: "198.51.100.20", deviceId: "pc-victim" })).statusCode).toBe(200);
  });

  it("one address's wrong tries do not block the real user on a new device either", async () => {
    const u = await newUser("victim3");
    for (let i = 0; i < 5; i++) expect((await login(u.username, "wrong", { xff: "198.51.100.67" })).statusCode).toBe(401);
    expect((await login(u.username, PW, { xff: "198.51.100.21", deviceId: "pc-brand-new" })).statusCode).toBe(200);
  });

  it("rotating addresses still hits a per-account ceiling, but a device that logged in before is let through", async () => {
    const u = await newUser("victim2");
    expect((await login(u.username, PW, { xff: "198.51.100.30", deviceId: "pc-known" })).statusCode).toBe(200);
    const codes: number[] = [];
    for (let i = 0; i < 17; i++) codes.push((await login(u.username, "wrong", { xff: `203.0.113.${100 + i}`, deviceId: `pc-guess-${i}` })).statusCode);
    expect(codes.slice(0, 15).every((c) => c === 401)).toBe(true);
    expect(codes.slice(15)).toEqual([429, 429]);
    // The known device, even from a new address (phone off the shop Wi-Fi), still gets in...
    expect((await login(u.username, PW, { xff: "198.51.100.31", deviceId: "pc-known" })).statusCode).toBe(200);
    // ...a device this account never logged in from waits out the minute (the trade-off, see DECISIONS).
    expect((await login(u.username, PW, { xff: "198.51.100.32", deviceId: "pc-new" })).statusCode).toBe(429);
  });

  it("a device whose login was ended from the logins screen is no longer trusted past the ceiling", async () => {
    const u = await newUser("victim4");
    const { accessToken } = (await login(u.username, PW, { xff: "198.51.100.33", deviceId: "pc-stolen" })).json();
    const [s] = await t.db.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.userId, u.id));
    const end = await t.app.inject({ method: "POST", url: `/auth/sessions/${s.familyId}/end`, headers: { authorization: `Bearer ${accessToken}` } });
    expect(end.statusCode).toBe(200);
    const codes: number[] = [];
    for (let i = 0; i < 16; i++) codes.push((await login(u.username, "wrong", { xff: `203.0.113.${150 + i}`, deviceId: "pc-stolen" })).statusCode);
    expect(codes.slice(0, 15).every((c) => c === 401)).toBe(true);
    expect(codes[15]).toBe(429);
    expect((await login(u.username, PW, { xff: "203.0.113.170", deviceId: "pc-stolen" })).statusCode).toBe(429);
  });

  it("IPv6 addresses in one /64 count as one address", async () => {
    const u = await newUser("v6user");
    for (let i = 0; i < 5; i++) expect((await login(u.username, "wrong", { xff: `2001:db8:1:2::${i + 1}` })).statusCode).toBe(401);
    expect((await login(u.username, "wrong", { xff: "2001:db8:1:2::99" })).statusCode).toBe(429);
  });

  it("one address trying many usernames is capped", async () => {
    const names = ["spray1", "spray2", "spray3", "spray4", "spray5", "spray6"];
    for (const n of names) await newUser(n);
    const codes: number[] = [];
    for (const n of names) for (let i = 0; i < 4; i++) codes.push((await login(n, "wrong", { xff: "203.0.113.50" })).statusCode);
    expect(codes.slice(0, 20).every((c) => c === 401)).toBe(true);
    expect(codes.slice(20).every((c) => c === 429)).toBe(true);
    // Another address is not affected.
    expect((await login("spray6", PW, { xff: "203.0.113.51" })).statusCode).toBe(200);
  });

  it("a good login clears that device's wrong tries", async () => {
    const u = await newUser("typo1");
    for (let i = 0; i < 4; i++) expect((await login(u.username, "wrong", { xff: "198.51.100.40", deviceId: "pc-typo" })).statusCode).toBe(401);
    expect((await login(u.username, PW, { xff: "198.51.100.40", deviceId: "pc-typo" })).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) expect((await login(u.username, "wrong", { xff: "198.51.100.40", deviceId: "pc-typo" })).statusCode).toBe(401);
  });

  it("an unknown username takes as long as a wrong password (no guessing names by timing)", async () => {
    const known: string[] = [];
    for (let i = 0; i < 5; i++) known.push((await newUser(`timing${i}`)).username);
    const off = await newUser("timingoff");
    const off2 = await newUser("timingoff2");
    await t.db.update(users).set({ active: false }).where(eq(users.id, off.id));
    await t.db.update(users).set({ active: false }).where(eq(users.id, off2.id));
    const time = async (username: string, i: number) => {
      const t0 = performance.now();
      const r = await login(username, "wrong-pass", { xff: `198.51.100.${150 + i}` });
      expect(r.statusCode).toBe(401);
      return performance.now() - t0;
    };
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const real: number[] = [], ghost: number[] = [], inactive: number[] = [];
    for (let i = 0; i < 5; i++) {
      real.push(await time(known[i], i));
      ghost.push(await time(`nosuchuser${i}`, 10 + i));
      inactive.push(await time(off.username, 20 + i));
    }
    expect(median(ghost) / median(real)).toBeGreaterThan(0.5);
    expect(median(inactive) / median(real)).toBeGreaterThan(0.5);
    // An inactive account never logs in, even with the right password.
    expect((await login(off2.username, PW, { xff: "198.51.100.199" })).statusCode).toBe(401);
  });
});

describe("change-password limit", () => {
  it("counts per user: a colleague behind the same address is not blocked, and a new X-Forwarded-For does not reset it", async () => {
    const a = await newUser("chpw1");
    const b = await newUser("chpw2");
    const tokA = (await login(a.username, PW, { ip: "10.20.0.1" })).json().accessToken as string;
    const tokB = (await login(b.username, PW, { ip: "10.20.0.1" })).json().accessToken as string;
    const change = (tok: string, xff: string) => t.app.inject({
      method: "POST", url: "/auth/change-password", payload: { currentPassword: "wrong-one", newPassword: "new-pass-12345" },
      remoteAddress: NGINX, headers: { authorization: `Bearer ${tok}`, "x-forwarded-for": xff },
    });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await change(tokA, "10.9.9.1")).statusCode);
    expect(codes.slice(0, 5)).toEqual([422, 422, 422, 422, 422]);
    expect(codes[5]).toBe(429);
    // Same shop address, another user: not blocked.
    expect((await change(tokB, "10.9.9.1")).statusCode).toBe(422);
    // The same user from another address: still blocked.
    expect((await change(tokA, "10.9.9.2")).statusCode).toBe(429);
  });
});
