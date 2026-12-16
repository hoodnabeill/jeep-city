import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createUser } from "../src/bootstrap";
import { auditLog, numberBlocks, sessions, users } from "../src/db/schema";
import { reserveBlock, TEMP_WO } from "../src/modules/numbering";
import { ADMIN, ENGINEER, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

describe("auth", () => {
  it("stores argon2id hashes, never the password", async () => {
    const [u] = await t.db.select().from(users).where(eq(users.username, ADMIN.username));
    expect(u.passwordHash.startsWith("$argon2id$")).toBe(true);
    expect(u.passwordHash).not.toContain(ADMIN.password);
  });

  it("logs in, returns the user and short-lived tokens, and audits", async () => {
    const r = await t.app.inject({ method: "POST", url: "/auth/login", payload: { username: "Ahmed", password: ADMIN.password }, remoteAddress: "10.1.0.1" });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.user).toMatchObject({ username: "ahmed", role: "admin" });
    const me = await t.app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${b.accessToken}` } });
    expect(me.json().name).toBe("أحمد الطنطاوي");
    expect((await t.db.select().from(auditLog).where(eq(auditLog.action, "auth.login"))).length).toBeGreaterThan(0);
  });

  it("wrong password: one Arabic message, no hint which part was wrong", async () => {
    for (const payload of [{ username: "ahmed", password: "nope" }, { username: "nobody", password: "nope" }]) {
      const r = await t.app.inject({ method: "POST", url: "/auth/login", payload, remoteAddress: "10.2.0.1" });
      expect(r.statusCode).toBe(401);
      expect(r.json().error.message).toBe("اسم المستخدم أو كلمة المرور غير صحيحة.");
    }
  });

  it("rate-limits wrong logins on one account from any address (more in auth-limits.test.ts)", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 16; i++) codes.push((await t.app.inject({ method: "POST", url: "/auth/login", payload: { username: i % 2 ? "Karim" : "karim", password: "x" }, headers: { "x-forwarded-for": `10.3.0.${i + 1}` } })).statusCode);
    expect(codes.slice(0, 15).every((c) => c === 401)).toBe(true);
    expect(codes[15]).toBe(429);
    const other = await t.app.inject({ method: "POST", url: "/auth/login", payload: { username: ENGINEER.username, password: ENGINEER.password }, remoteAddress: "10.3.0.2" });
    expect(other.statusCode).toBe(200);
  });

  // Each scenario gets its own user: logins are limited to 5 a minute per username.
  const newUser = async (username: string, role: "admin" | "engineer" = "engineer") => {
    const u = { username, displayName: username, role, password: "user-pass-1234" };
    return { ...u, id: await createUser(t.db, u) };
  };
  const refresh = (refreshToken: string) => t.app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken } });
  const liveSessions = (userId: string) => t.db.select().from(sessions).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));

  it("refresh rotates; reusing a token within 30 s (lost reply, second tab) gets new tokens in the same login", async () => {
    const u = await newUser("retry1");
    const first = await t.login(u, "10.4.0.1");
    const r1 = await refresh(first.refreshToken);
    expect(r1.statusCode).toBe(200);
    const second = r1.json();
    const again = await refresh(first.refreshToken);
    expect(again.statusCode).toBe(200);
    expect(again.json().refreshToken).not.toBe(second.refreshToken);
    expect((await refresh(second.refreshToken)).statusCode).toBe(200);
    const fams = new Set((await t.db.select().from(sessions).where(eq(sessions.userId, u.id))).map((s) => s.familyId));
    expect(fams.size).toBe(1);
  });

  it("reusing a token rotated more than 30 s ago ends the whole login", async () => {
    const u = await newUser("reuse1");
    const first = await t.login(u, "10.4.0.2");
    const second = (await refresh(first.refreshToken)).json();
    await t.db.execute(sql`update sessions set revoked_at = revoked_at - interval '60 seconds' where user_id = ${u.id} and revoked_at is not null`);
    const reuse = await refresh(first.refreshToken);
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error.message).toBe("انتهت الجلسة. سجّل الدخول مرة أخرى.");
    expect(await liveSessions(u.id)).toHaveLength(0);
    expect((await t.db.select().from(auditLog).where(and(eq(auditLog.action, "auth.refresh_reuse"), eq(auditLog.userId, u.id)))).length).toBe(1);
    expect((await refresh(second.refreshToken)).statusCode).toBe(401);
  });

  it("change-password ends the other devices at once and keeps this one", async () => {
    const u = await newUser("pwchange1");
    const a = await t.login(u, "10.4.0.3"), b = await t.login(u, "10.4.0.4");
    const r = await t.app.inject({ method: "POST", url: "/auth/change-password", headers: t.as(a.accessToken), payload: { currentPassword: u.password, newPassword: "user-pass-5678" } });
    expect(r.statusCode).toBe(200);
    expect((await refresh(b.refreshToken)).statusCode).toBe(401);
    expect((await refresh(a.refreshToken)).statusCode).toBe(200);
  });

  it("an admin setting a user's password ends all that user's logins", async () => {
    const u = await newUser("pwadmin1");
    const a = await t.login(u, "10.4.0.5"), b = await t.login(u, "10.4.0.6");
    const r = await t.app.inject({ method: "PATCH", url: `/users/${u.id}`, headers: t.as(t.adminToken), payload: { password: "admin-set-1234" } });
    expect(r.statusCode).toBe(200);
    expect((await refresh(a.refreshToken)).statusCode).toBe(401);
    expect((await refresh(b.refreshToken)).statusCode).toBe(401);
    expect(await liveSessions(u.id)).toHaveLength(0);
  });

  it("an owner setting their own password keeps their device and ends the others", async () => {
    const u = await newUser("pwself1", "admin");
    await t.db.update(users).set({ isOwner: true }).where(eq(users.id, u.id)); // an admin account is an owner's to change
    const a = await t.login(u, "10.4.0.7"), b = await t.login(u, "10.4.0.8");
    const r = await t.app.inject({ method: "PATCH", url: `/users/${u.id}`, headers: t.as(a.accessToken), payload: { password: "self-set-1234" } });
    expect(r.statusCode).toBe(200);
    expect((await refresh(b.refreshToken)).statusCode).toBe(401);
    expect((await refresh(a.refreshToken)).statusCode).toBe(200);
  });

  it("rejects missing, forged and deactivated tokens", async () => {
    expect((await t.app.inject({ method: "GET", url: "/auth/me" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/auth/me", headers: { authorization: "Bearer abc.def.ghi" } })).statusCode).toBe(401);
    const tok = (await t.login(ENGINEER, "10.5.0.1")).accessToken;
    await t.db.update(users).set({ active: false }).where(eq(users.username, ENGINEER.username));
    expect((await t.app.inject({ method: "GET", url: "/auth/me", headers: { authorization: `Bearer ${tok}` } })).statusCode).toBe(401);
    await t.db.update(users).set({ active: true }).where(eq(users.username, ENGINEER.username));
  });
});

describe("numbering", () => {
  it("device blocks are temporary numbers only: no real work-order number is reserved, so numbers never skip", async () => {
    const a = await t.db.transaction((tx) => reserveBlock(tx, "work_order", "pc-1", 20));
    const b = await t.db.transaction((tx) => reserveBlock(tx, "work_order", "pc-2", 20));
    expect(a).toEqual(TEMP_WO);
    expect(b).toEqual(TEMP_WO);
    const r = await t.app.inject({ method: "POST", url: "/numbers/blocks", headers: t.as(t.engineerToken), payload: { series: "work_order", size: 5 } });
    expect(r.json()).toEqual(TEMP_WO);
    expect((await t.db.select().from(numberBlocks)).length).toBe(0);
    const [wo] = ((await t.db.execute(sql`select next_value from number_series where series = 'work_order'`)) as unknown as { rows: { next_value: string }[] }).rows;
    expect(Number(wo.next_value)).toBe(13548);
    const [st] = ((await t.db.execute(sql`select next_value from number_series where series = 'statement'`)) as unknown as { rows: { next_value: string }[] }).rows;
    expect(Number(st.next_value)).toBe(9309);
  });
});
