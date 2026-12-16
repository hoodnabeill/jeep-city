/**
 * H13: one guard (assertCanManage) decides who may manage an account, on the users screen and on the logins screen:
 * an owner's account only by that owner (another owner may fix the name, title and InstaPay number), an admin's
 * account only by an owner, an engineer's by anyone with settings.manage. The stricter rule of the two old copies
 * holds: admin accounts are an owner's even before any owner is set.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createUser } from "../src/bootstrap";
import { users } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t?.close(); });
const call = (method: "GET" | "PATCH" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const code = async (r: ReturnType<typeof call>) => { const x = await r; return x.statusCode >= 400 ? x.json().error.code : x.statusCode; };
const user = async (username: string, role: "admin" | "engineer") => {
  const u = { username, displayName: username, role, password: "user-pass-1234" };
  const id = await createUser(t.db, u);
  return { id, token: (await t.login(u, `10.7.0.${Math.floor(Math.random() * 200) + 1}`)).accessToken };
};

describe("who may manage an account", () => {
  it("before any owner is set, an admin manages engineers but not admin accounts, on both screens", async () => {
    const other = await user("other-admin", "admin");
    expect(await code(call("POST", "/users", t.adminToken, { username: "admin3", displayName: "مدير", role: "admin", password: "admin3-pass-1" }))).toBe("owners_only");
    expect(await code(call("PATCH", `/users/${other.id}`, t.adminToken, { displayName: "مدير تاني" }))).toBe("owners_only");
    expect(await code(call("PATCH", `/users/${t.engineerId}`, t.adminToken, { role: "admin" }))).toBe("owners_only");
    expect(await code(call("GET", `/auth/sessions?userId=${other.id}`, t.adminToken))).toBe("owners_only");
    // Engineers: both screens.
    expect(await code(call("PATCH", `/users/${t.engineerId}`, t.adminToken, { displayName: "محمود س" }))).toBe(200);
    expect(await code(call("GET", `/auth/sessions?userId=${t.engineerId}`, t.adminToken))).toBe(200);
    // An engineer manages nobody else.
    expect(await code(call("GET", `/auth/sessions?userId=${t.adminId}`, t.engineerToken))).toBe("forbidden");
    expect(await code(call("PATCH", `/users/${t.adminId}`, t.engineerToken, { displayName: "x y" }))).toBe("forbidden");
  });

  it("an owner manages admins; an owner's account is the owner's, apart from name, title and InstaPay by another owner", async () => {
    const a = await user("owner-x", "admin"), b = await user("owner-y", "admin");
    await t.db.update(users).set({ isOwner: true, permissions: null }).where(eq(users.id, a.id));
    await t.db.update(users).set({ isOwner: true, permissions: null }).where(eq(users.id, b.id));
    const admin = await user("plain-admin", "admin");
    expect(await code(call("PATCH", `/users/${admin.id}`, a.token, { displayName: "مدير عادي" }))).toBe(200);
    expect(await code(call("GET", `/auth/sessions?userId=${admin.id}`, a.token))).toBe(200);
    expect(await code(call("POST", "/users", a.token, { username: "admin4", displayName: "مدير", role: "admin", password: "admin4-pass-1" }))).toBe(201);
    expect(await code(call("PATCH", `/users/${b.id}`, a.token, { title: "شريك" }))).toBe(200);
    expect(await code(call("PATCH", `/users/${b.id}`, a.token, { password: "taken-over-9" }))).toBe("owner_locked");
    expect(await code(call("GET", `/auth/sessions?userId=${b.id}`, a.token))).toBe("owner_locked");
    expect(await code(call("GET", `/auth/sessions?userId=${b.id}`, t.adminToken))).toBe("owner_locked");
    expect(await code(call("PATCH", `/users/${b.id}`, t.adminToken, { title: "x" }))).toBe("owner_locked");
    // Your own logins are always yours.
    expect(await code(call("GET", `/auth/sessions?userId=${admin.id}`, admin.token))).toBe(200);
  });
});
