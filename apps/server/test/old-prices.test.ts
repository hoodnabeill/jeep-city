/** Phase L, old prices: a user with a price limit N sees the prices of a car's N newest older statements; today's always show. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { egp, qty, uuidv7 } from "@jc/core";
import { auditLog, docLines, statements, users, workOrders } from "../src/db/schema";
import { pull } from "../src/modules/sync";
import { mainWarehouseId } from "../src/modules/stock";
import { makeCustomerCar, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
let car: { customerId: string; vehicleId: string };
const st: { older: string; old: string; today: string } = { older: "", old: "", today: "" };
const wo: { older: string; old: string; today: string } = { older: "", old: "", today: "" };
let woNumber = 31000;

/** A job on the shared car with one labor line, closed by the admin with a statement. */
async function visit(pricePt: number) {
  const id = uuidv7(), statementId = uuidv7();
  await t.db.insert(workOrders).values({ id, number: woNumber++, customerId: car.customerId, vehicleId: car.vehicleId, receptionUserId: t.engineerId, enteredAt: new Date(), odometerIn: 100000 + woNumber, complaint: "صيانة", warehouseId: await mainWarehouseId(t.db) });
  await t.db.insert(docLines).values({ id: uuidv7(), workOrderId: id, category: "labor", name: "صيانة دورية", qtyMilli: qty(1), unitPricePt: pricePt });
  const r = await t.app.inject({ method: "POST", url: "/statements", headers: t.as(t.adminToken), payload: { id: statementId, workOrderId: id, payments: [{ methodId: "cash", amountPt: pricePt }] } });
  expect(r.statusCode).toBe(201);
  return { wo: id, st: statementId };
}
const limit = (n: number | null) => t.db.update(users).set({ priceHistoryLimit: n }).where(eq(users.id, t.engineerId));
const get = (url: string, token = t.engineerToken) => t.app.inject({ method: "GET", url, headers: t.as(token) }).then((r) => { expect(r.statusCode).toBe(200); return r.json(); });
const listed = async (token = t.engineerToken) => (await get(`/statements?customerId=${car.customerId}`, token)) as { id: string; amountDuePt: number | null; paidPt: number | null; pricesHidden?: boolean }[];

beforeAll(async () => {
  t = await setup();
  car = await makeCustomerCar(t.db);
  const a = await visit(egp(1000)), b = await visit(egp(2000)), c = await visit(egp(3000));
  Object.assign(st, { older: a.st, old: b.st, today: c.st });
  Object.assign(wo, { older: a.wo, old: b.wo, today: c.wo });
  await t.db.update(statements).set({ statementDate: "2026-10-01" }).where(eq(statements.id, st.older));
  await t.db.update(statements).set({ statementDate: "2026-11-01" }).where(eq(statements.id, st.old));
});
afterAll(async () => { await t.close(); });

describe("engineer with limit 0", () => {
  beforeAll(async () => { await limit(0); });

  it("the list hides both old statements and keeps today's", async () => {
    const rows = await listed();
    const by = (id: string) => rows.find((r) => r.id === id)!;
    for (const id of [st.older, st.old]) expect(by(id)).toMatchObject({ amountDuePt: null, paidPt: null, pricesHidden: true });
    expect(by(st.today)).toMatchObject({ amountDuePt: egp(3000), paidPt: egp(3000) });
    expect(by(st.today).pricesHidden).toBeUndefined();
  });

  it("an old statement has no line prices, totals or payment amounts; names and quantities stay", async () => {
    const s = await get(`/statements/${st.old}`);
    expect(s).toMatchObject({ pricesHidden: true, amountDuePt: null, totals: null, amountInWords: null, number: expect.any(Number) });
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toMatchObject({ name: "صيانة دورية", qtyMilli: qty(1), unitPricePt: null });
    expect(s.payments[0]).toMatchObject({ methodId: "cash", amountPt: null });
    const today = await get(`/statements/${st.today}`);
    expect(today.amountDuePt).toBe(egp(3000));
    expect(today.pricesHidden).toBeUndefined();
  });

  it("its closed work order has no line prices; today's keeps them", async () => {
    const w = await get(`/work-orders/${wo.old}`);
    expect(w.pricesHidden).toBe(true);
    expect(w.lines[0].unitPricePt).toBeNull();
    expect((await get(`/work-orders/${wo.today}`)).lines[0].unitPricePt).toBe(egp(3000));
  });

  it("no customer status link (job-card QR) for an old job, since the public page shows its amounts", async () => {
    const share = (id: string, token = t.engineerToken) => t.app.inject({ method: "POST", url: "/share", headers: t.as(token), payload: { workOrderId: id } });
    expect((await share(wo.old)).statusCode).toBe(403);
    expect((await share(wo.today)).statusCode).toBe(201);
    expect((await share(wo.old, t.adminToken)).statusCode).toBe(201);
  });

  it("an open work order is never hidden", async () => {
    const id = uuidv7();
    await t.db.insert(workOrders).values({ id, number: woNumber++, customerId: car.customerId, vehicleId: car.vehicleId, receptionUserId: t.engineerId, enteredAt: new Date(), odometerIn: 200000, complaint: "كشف", warehouseId: await mainWarehouseId(t.db) });
    await t.db.insert(docLines).values({ id: uuidv7(), workOrderId: id, category: "labor", name: "كشف", qtyMilli: qty(1), unitPricePt: egp(150) });
    const w = await get(`/work-orders/${id}`);
    expect(w.pricesHidden).toBeUndefined();
    expect(w.lines[0].unitPricePt).toBe(egp(150));
  });

  it("the car history shows no amount for old visits", async () => {
    const h = await get(`/vehicles/${car.vehicleId}/history`);
    const of = (w: string) => h.visits.find((v: { workOrder: { id: string } }) => v.workOrder.id === w).statement;
    expect(of(wo.old)).toMatchObject({ amountDuePt: null, pricesHidden: true });
    expect(of(wo.older).amountDuePt).toBeNull();
    expect(of(wo.today).amountDuePt).toBe(egp(3000));
  });

  it("sync pull carries no statement amounts for the engineer, and all of them for an admin", async () => {
    const [eng] = await t.db.select().from(users).where(eq(users.id, t.engineerId));
    const mine = (await pull(t.db, { role: eng.role, permissions: eng.permissions, owner: eng.isOwner, priceHistoryLimit: eng.priceHistoryLimit }, 0)).rows;
    const ours = (rs: Record<string, unknown>[]) => rs.filter((r) => [st.older, st.old, st.today].includes((r.statementId ?? r.id) as string));
    expect(ours(mine.statements)).toHaveLength(3);
    for (const r of ours(mine.statements)) { expect(r).not.toHaveProperty("amountDuePt"); expect(r).not.toHaveProperty("totals"); expect(r).not.toHaveProperty("discounts"); }
    for (const r of ours(mine.payments)) expect(r).not.toHaveProperty("amountPt");
    for (const r of ours(mine.docLines)) expect(r).not.toHaveProperty("unitPricePt");
    expect(mine.docLines.some((r) => !r.statementId && r.unitPricePt !== undefined)).toBe(true); // the open job keeps its prices
    // Through the route too, with the actor of the request.
    const viaRoute = (await get("/sync/pull?since=0")).rows;
    expect(ours(viaRoute.statements).every((r: Record<string, unknown>) => !("amountDuePt" in r))).toBe(true);
    const admin = (await get("/sync/pull?since=0", t.adminToken)).rows;
    expect(ours(admin.statements).every((r: Record<string, unknown>) => typeof r.amountDuePt === "number" && r.totals)).toBe(true);
    expect(ours(admin.payments).every((r: Record<string, unknown>) => typeof r.amountPt === "number")).toBe(true);
    expect(ours(admin.docLines).every((r: Record<string, unknown>) => typeof r.unitPricePt === "number")).toBe(true);
  });

  it("the admin sees everything", async () => {
    for (const r of await listed(t.adminToken)) { expect(r.amountDuePt).toEqual(expect.any(Number)); expect(r.pricesHidden).toBeUndefined(); }
    expect((await get(`/statements/${st.older}`, t.adminToken)).lines[0].unitPricePt).toBe(egp(1000));
    expect((await get(`/work-orders/${wo.older}`, t.adminToken)).lines[0].unitPricePt).toBe(egp(1000));
  });
});

describe("engineer with limit 1", () => {
  beforeAll(async () => { await limit(1); });

  it("sees the newest old statement of the car, not the one before it; today's does not use up the one", async () => {
    const rows = await listed();
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by(st.old).amountDuePt).toBe(egp(2000));
    expect(by(st.older)).toMatchObject({ amountDuePt: null, pricesHidden: true });
    expect(by(st.today).amountDuePt).toBe(egp(3000));
    expect((await get(`/statements/${st.old}`)).lines[0].unitPricePt).toBe(egp(2000));
    expect((await get(`/statements/${st.older}`)).pricesHidden).toBe(true);
    expect((await get(`/work-orders/${wo.older}`)).lines[0].unitPricePt).toBeNull();
  });

  it("with no limit (null) the engineer sees all", async () => {
    await limit(null);
    expect((await listed()).every((r) => !r.pricesHidden)).toBe(true);
  });
});

describe("users carry the limit", () => {
  const call = (method: "POST" | "PATCH" | "GET", url: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(t.adminToken), payload: payload as object });

  it("PATCH /users sets it, GET /users returns it, and it is audited", async () => {
    const r = await call("PATCH", `/users/${t.engineerId}`, { priceHistoryLimit: 3 });
    expect(r.statusCode).toBe(200);
    const list = (await call("GET", "/users")).json() as { id: string; priceHistoryLimit: number | null }[];
    expect(list.find((u) => u.id === t.engineerId)!.priceHistoryLimit).toBe(3);
    expect((await call("PATCH", `/users/${t.engineerId}`, { priceHistoryLimit: -1 })).statusCode).toBe(422);
    expect((await call("PATCH", `/users/${t.engineerId}`, { priceHistoryLimit: null })).statusCode).toBe(200);
    const [u] = await t.db.select().from(users).where(eq(users.id, t.engineerId));
    expect(u.priceHistoryLimit).toBeNull();
    const log = await t.db.select().from(auditLog).where(eq(auditLog.action, "user.update"));
    expect(log.some((l) => (l.before as { priceHistoryLimit?: number })?.priceHistoryLimit === 3 && (l.after as { priceHistoryLimit?: unknown })?.priceHistoryLimit === null)).toBe(true);
  });

  it("a new engineer starts at 0, a new admin at all", async () => {
    // Only an owner adds admin accounts (assertCanManage); what src/tools/set-owners.ts does.
    await t.db.update(users).set({ isOwner: true }).where(eq(users.id, t.adminId));
    const e = await call("POST", "/users", { username: "samir", displayName: "سمير", role: "engineer", password: "samir-pass-1" });
    const a = await call("POST", "/users", { username: "mona", displayName: "منى", role: "admin", password: "mona-pass-12" });
    const s = await call("POST", "/users", { username: "tarek", displayName: "طارق", role: "engineer", password: "tarek-pass-1", priceHistoryLimit: 2 });
    const lim = async (id: string) => (await t.db.select().from(users).where(eq(users.id, id)))[0].priceHistoryLimit;
    expect(await lim(e.json().id)).toBe(0);
    expect(await lim(a.json().id)).toBeNull();
    expect(await lim(s.json().id)).toBe(2);
  });

  it("an owner can't be limited, and sees everything even with a limit in the database", async () => {
    await t.db.update(users).set({ isOwner: true }).where(eq(users.id, t.adminId));
    const r = await call("PATCH", `/users/${t.adminId}`, { priceHistoryLimit: 0 });
    expect(r.statusCode).toBe(422);
    await t.db.update(users).set({ priceHistoryLimit: 0 }).where(eq(users.id, t.adminId));
    expect((await listed(t.adminToken)).every((r) => !r.pricesHidden)).toBe(true);
  });
});
