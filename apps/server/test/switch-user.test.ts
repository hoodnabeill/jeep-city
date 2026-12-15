import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "@jc/core";
import { createUser } from "../src/bootstrap";
import { auditLog, pushSubscriptions, sessions } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

const PW = "user-pass-1234";
const newUser = async (username: string) => ({ username, password: PW, id: await createUser(t.db, { username, displayName: username, role: "admin", password: PW }) });
const login = (u: { username: string; password: string }, deviceId: string, extra: object = {}, ip = "10.7.0.1") =>
  t.app.inject({ method: "POST", url: "/auth/login", payload: { username: u.username, password: u.password, deviceId, ...extra }, remoteAddress: ip });
const me = (token: string) => t.app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${token}` } });
const refresh = (refreshToken: string) => t.app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } });

describe("switch user on a shared PC", () => {
  it("the next login on the PC ends the login it replaces, even when the switch happened with no connection", async () => {
    const owner = await newUser("sw-owner"), clerk = await newUser("sw-clerk");
    const a = (await login(owner, "pc-counter")).json() as { accessToken: string; refreshToken: string };
    await t.db.insert(pushSubscriptions).values({ id: uuidv7(), userId: owner.id, endpoint: "https://push.example/sw-counter", p256dh: "k", auth: "a", deviceId: "pc-counter" });
    // «تبديل المستخدم» with the server out of reach: the app could not send /auth/logout, so it hands the token to the next login.
    const b = await login(clerk, "pc-counter", { endRefreshTokens: [a.refreshToken] });
    expect(b.statusCode).toBe(200);
    expect((await me(b.json().accessToken)).statusCode).toBe(200);
    // The owner's login is over at once: its access token and refresh token are dead, and it is not reported as stolen.
    expect((await me(a.accessToken)).statusCode).toBe(401);
    expect((await refresh(a.refreshToken)).statusCode).toBe(401);
    const reuse = await t.db.select().from(auditLog).where(and(eq(auditLog.action, "auth.refresh_reuse"), eq(auditLog.userId, owner.id)));
    expect(reuse).toHaveLength(0);
    // Ended as a logout: the PC stops getting the owner's notifications, and keeps its pass past the login ceiling.
    expect(await t.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, owner.id))).toHaveLength(0);
    const rows = await t.db.select({ reason: sessions.revokedReason, revokedAt: sessions.revokedAt }).from(sessions).where(eq(sessions.userId, owner.id));
    expect(rows.every((r) => r.revokedAt && r.reason === "logout")).toBe(true);
  });

  it("an unknown or already ended token does not stop the login", async () => {
    const u = await newUser("sw-u1");
    const a = (await login(u, "pc-x")).json() as { refreshToken: string };
    await t.app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: a.refreshToken } });
    const r = await login(u, "pc-x", { endRefreshTokens: [a.refreshToken, "x".repeat(43)] });
    expect(r.statusCode).toBe(200);
  });

  it("a logout sent with the token a refresh just replaced still ends the login (the app does not wait for a refresh in flight)", async () => {
    const u = await newUser("sw-u2");
    const a = (await login(u, "pc-z")).json() as { refreshToken: string };
    const b = (await refresh(a.refreshToken)).json() as { accessToken: string; refreshToken: string };
    await t.app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: a.refreshToken } });
    expect((await refresh(b.refreshToken)).statusCode).toBe(401);
    expect((await me(b.accessToken)).statusCode).toBe(401);
  });

  it("a wrong password ends nothing", async () => {
    const owner = await newUser("sw-owner2"), clerk = await newUser("sw-clerk2");
    const a = (await login(owner, "pc-y")).json() as { accessToken: string; refreshToken: string };
    const r = await login({ ...clerk, password: "wrong-pass-1" }, "pc-y", { endRefreshTokens: [a.refreshToken] });
    expect(r.statusCode).toBe(401);
    expect((await me(a.accessToken)).statusCode).toBe(200);
  });
});
