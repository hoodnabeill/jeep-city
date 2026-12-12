/** Owners (set only on the server) and the forced password change. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { can } from "@jc/core";
import { createUser } from "../src/bootstrap";
import { users } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "PATCH" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });

// The login answer also carries the user (the helper types only the tokens).
const loginUser = async (u: { username: string; password: string }, ip: string) => (await t.login(u, ip)) as unknown as { accessToken: string; user: { mustChangePassword: boolean } };
const OWNER_A = { username: "owner-a", displayName: "المالك أ", role: "admin" as const, password: "owner-a-pass-1" };
const OWNER_B = { username: "owner-b", displayName: "المالك ب", role: "admin" as const, password: "owner-b-pass-1" };

describe("owners", () => {
  let a: string, b: string, aToken: string, bToken: string;
  beforeAll(async () => {
    a = await createUser(t.db, OWNER_A); b = await createUser(t.db, OWNER_B);
    // What src/tools/set-owners.ts does.
    await t.db.update(users).set({ isOwner: true, role: "admin", permissions: null }).where(eq(users.id, a));
    await t.db.update(users).set({ isOwner: true, role: "admin", permissions: null }).where(eq(users.id, b));
    aToken = (await t.login(OWNER_A, "10.0.1.1")).accessToken; bToken = (await t.login(OWNER_B, "10.0.1.2")).accessToken;
  });

  it("an owner holds every permission, whatever the stored list says", () => {
    expect(can({ role: "engineer", permissions: [], owner: true }, "settings.manage")).toBe(true);
    expect(can({ role: "admin", permissions: [] }, "settings.manage")).toBe(false);
  });

  it("nobody can change an owner's account: not an admin, not the other owner", async () => {
    expect((await call("PATCH", `/users/${a}`, t.adminToken, { permissions: [] })).statusCode).toBe(403);
    expect((await call("PATCH", `/users/${a}`, t.adminToken, { password: "stolen-pass-9" })).statusCode).toBe(403);
    expect((await call("PATCH", `/users/${a}`, bToken, { active: false })).statusCode).toBe(403);
    expect((await call("PATCH", `/users/${a}`, bToken, { password: "taken-over-9" })).statusCode).toBe(403);
    expect((await call("PATCH", `/users/${a}`, t.adminToken, { displayName: "x y" })).statusCode).toBe(403);
    // The owner's own permissions are fixed; the name is theirs to change.
    expect((await call("PATCH", `/users/${a}`, aToken, { permissions: ["session.use"] })).statusCode).toBe(422);
    expect((await call("PATCH", `/users/${a}`, aToken, { displayName: "المالك الأول" })).statusCode).toBe(200);
  });

  it("an owner can show a title under the name and stays an owner with every permission", async () => {
    expect((await call("PATCH", `/users/${a}`, aToken, { displayName: "المالك الأول", title: "مطوّر برمجيات" })).statusCode).toBe(200);
    const me = (await call("GET", "/auth/me", aToken)).json();
    expect([me.title, me.owner]).toEqual(["مطوّر برمجيات", true]);
    expect((await call("PATCH", `/users/${a}`, t.adminToken, { title: "حاجة تانية" })).statusCode).toBe(403);
    // the other owner can help with the name, title and InstaPay number
    expect((await call("PATCH", `/users/${a}`, bToken, { title: "شريك", instapayNumber: "01100045555" })).statusCode).toBe(200);
    expect((await call("GET", "/auth/me", aToken)).json()).toMatchObject({ title: "شريك", owner: true });
    expect((await call("GET", "/cash/current", aToken)).statusCode).toBe(200);
  });

  it("the app cannot make an owner; once owners exist only an owner manages admin accounts", async () => {
    const r = await call("POST", "/users", aToken, { username: "sneaky", displayName: "حد", role: "engineer", password: "sneaky-pass-1", isOwner: true, owner: true });
    expect(r.statusCode).toBe(201);
    expect((await t.db.select().from(users).where(eq(users.id, r.json().id)))[0].isOwner).toBe(false);
    expect((await call("POST", "/users", t.adminToken, { username: "admin2", displayName: "مدير تاني", role: "admin", password: "admin2-pass-1" })).statusCode).toBe(403);
    expect((await call("PATCH", `/users/${r.json().id}`, t.adminToken, { role: "admin" })).statusCode).toBe(403);
    expect((await call("POST", "/users", aToken, { username: "admin2", displayName: "مدير تاني", role: "admin", password: "admin2-pass-1" })).statusCode).toBe(201);
    // Admins still manage engineers.
    expect((await call("PATCH", `/users/${t.engineerId}`, t.adminToken, { displayName: "محمود س" })).statusCode).toBe(200);
    const list = (await call("GET", "/users", aToken)).json() as { id: string; owner: boolean }[];
    expect(list.filter((u) => u.owner).map((u) => u.id).sort()).toEqual([a, b].sort());
  });
});

describe("forced password change", () => {
  const TEMP = { username: "newbie", displayName: "موظف جديد", role: "engineer" as const, password: "temp-pass-123" };
  it("a password typed by an admin must be replaced before anything else works", async () => {
    // An admin creates the account (owners exist, so an admin can still make engineers); the typed password is temporary.
    const made = await call("POST", "/users", t.adminToken, { ...TEMP });
    expect(made.statusCode).toBe(201);
    const login = await loginUser(TEMP, "10.0.2.1");
    expect(login.user.mustChangePassword).toBe(true);
    const tok = login.accessToken;
    expect((await call("GET", "/customers", tok)).statusCode).toBe(403);
    expect((await call("GET", "/customers", tok)).json().error.code).toBe("password_change_required");
    expect((await call("GET", "/auth/me", tok)).statusCode).toBe(200);
    expect((await call("POST", "/auth/change-password", tok, { currentPassword: "wrong-one", newPassword: "fresh-pass-456" })).statusCode).toBe(422);
    expect((await call("POST", "/auth/change-password", tok, { currentPassword: TEMP.password, newPassword: TEMP.password })).statusCode).toBe(422);
    expect((await call("POST", "/auth/change-password", tok, { currentPassword: TEMP.password, newPassword: "short" })).statusCode).toBe(422);
    expect((await call("POST", "/auth/change-password", tok, { currentPassword: TEMP.password, newPassword: "fresh-pass-456" })).statusCode).toBe(200);
    expect((await call("GET", "/customers", tok)).statusCode).toBe(200);
    expect((await loginUser({ ...TEMP, password: "fresh-pass-456" }, "10.0.2.2")).user.mustChangePassword).toBe(false);
  });

  it("an admin resetting a password sets the flag again; changing your own does not", async () => {
    const [u] = await t.db.select({ id: users.id }).from(users).where(eq(users.username, TEMP.username));
    expect((await call("PATCH", `/users/${u.id}`, t.adminToken, { password: "reset-pass-789" })).statusCode).toBe(200);
    expect((await t.db.select().from(users).where(eq(users.id, u.id)))[0].mustChangePassword).toBe(true);
  });
});
