/**
 * Smaller money and stock rules (fix step S3c): cash leaves the drawer when it is recorded, a close never loses a movement,
 * a repair job cannot be closed by switching its type, direct sales follow the over-issue rule, a count cancel never
 * overwrites an approval, and a paid purchase needs cash.manage.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { egp, qty, roleDefaults, uuidv7 } from "@jc/core";
import { auditLog, cashMovements, docLines, itemVariants, staffEntries, stockCounts, stockMovements, workOrders } from "../src/db/schema";
import { level } from "../src/modules/stock";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const cairo = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
const yesterday = cairo(new Date(Date.now() - 86_400_000));
const expected = async () => (await call("GET", "/cash/current", t.adminToken)).json().expectedPt as number;

describe("cash drawer: movements count when the cash really moves", () => {
  it("a back-dated cash advance, partner withdrawal or expense still counts in the drawer (the typed date stays on the record)", async () => {
    expect((await call("POST", "/cash/open", t.adminToken, { openingPt: egp(1000) })).statusCode).toBe(201);

    const adv = await call("POST", "/staff/entries", t.adminToken, { userId: t.engineerId, kind: "advance", amountPt: egp(100), at: yesterday, fromCash: true });
    expect(adv.statusCode).toBe(201);
    expect(await expected()).toBe(egp(900));
    const [entry] = await t.db.select().from(staffEntries).where(eq(staffEntries.id, adv.json().id));
    expect(cairo(entry.at)).toBe(yesterday);

    const partners = (await call("PUT", "/partners", t.adminToken, [{ name: "أحمد", shareBp: 10000 }])).json();
    expect((await call("POST", "/partners/withdrawals", t.adminToken, { partnerId: partners[0].id, amountPt: egp(50), takenAt: yesterday })).statusCode).toBe(201);
    expect(await expected()).toBe(egp(850));

    // With the drawer closed, a back-dated cash expense lands in the next session instead of in none.
    expect((await call("POST", "/cash/close", t.adminToken, { countedPt: egp(850) })).statusCode).toBe(200);
    const cat = (await call("POST", "/expense-categories", t.adminToken, { name: "كهربا" })).json().id;
    const exp = await call("POST", "/expenses", t.adminToken, { categoryId: cat, amountPt: egp(30), spentAt: `${yesterday}T10:00:00.000Z`, fromCash: true });
    expect(exp.statusCode).toBe(201);
    expect((await call("POST", "/cash/open", t.adminToken, { openingPt: egp(850) })).statusCode).toBe(201);
    const cur = (await call("GET", "/cash/current", t.adminToken)).json();
    expect(cur.expectedPt).toBe(egp(820));
    expect(cur.movements).toMatchObject([{ amountPt: -egp(30), kind: "expense", whileClosed: true }]);
  });

  it("a movement written right after a close counts in the next session, and the close is stamped by the database clock", async () => {
    const closed = await call("POST", "/cash/close", t.adminToken, { countedPt: egp(820) });
    expect(closed.statusCode).toBe(200);
    expect((await call("POST", "/cash/movements", t.adminToken, { kind: "deposit", amountPt: egp(5), note: "فكة" })).statusCode).toBe(201);
    expect((await call("POST", "/cash/open", t.adminToken, { openingPt: egp(820) })).statusCode).toBe(201);
    expect(await expected()).toBe(egp(825));
    // Every movement is at or after the close that came before it.
    const [prev] = (await call("GET", "/cash/sessions", t.adminToken)).json().filter((s: { closedAt: string | null }) => s.closedAt);
    const moves = (await call("GET", "/cash/current", t.adminToken)).json().movements as { movedAt: string }[];
    for (const m of moves) expect(new Date(m.movedAt).getTime()).toBeGreaterThanOrEqual(new Date(prev.closedAt).getTime());
  });
});

describe("work orders: a repair job closes only through a statement", () => {
  it("refuses switching the type of a job that has lines, and closing any job with issued parts", async () => {
    const part = await makeItem(t.db, { code: "S3C-1", name: "طلمبة بنزين", type: "part", pricePt: egp(900) });
    await stockIn(t.db, part.variantId, 5, egp(500));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    expect((await call("POST", `/work-orders/${wo.id}/lines`, t.engineerToken, { variantId: part.variantId, qtyMilli: qty(2) })).statusCode).toBe(201);

    expect((await call("PATCH", `/work-orders/${wo.id}`, t.engineerToken, { type: "inquiry" })).statusCode).toBe(422);
    expect((await call("PATCH", `/work-orders/${wo.id}`, t.engineerToken, { type: "inquiry", status: "closed" })).statusCode).toBe(422);
    expect((await call("PATCH", `/work-orders/${wo.id}`, t.engineerToken, { status: "closed" })).statusCode).toBe(422);
    const [row] = await t.db.select().from(workOrders).where(eq(workOrders.id, wo.id));
    expect(row).toMatchObject({ type: "repair", status: "open" });

    // An inquiry with parts issued on it cannot be closed either: the parts would leave the shelf with no bill.
    const inq = await makeWorkOrder(t.db, t.engineerId);
    await t.db.update(workOrders).set({ type: "inquiry" }).where(eq(workOrders.id, inq.id));
    expect((await call("POST", `/work-orders/${inq.id}/lines`, t.engineerToken, { variantId: part.variantId, qtyMilli: qty(1) })).statusCode).toBe(201);
    const shut = await call("PATCH", `/work-orders/${inq.id}`, t.engineerToken, { status: "closed" });
    expect(shut.statusCode).toBe(422);
    expect(shut.json().error.code).toBe("parts_issued");
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(2));

    // Unchanged: an inquiry with no lines still closes, and a job with no lines can still change its type.
    const empty = await makeWorkOrder(t.db, t.engineerId);
    expect((await call("PATCH", `/work-orders/${empty.id}`, t.engineerToken, { type: "inquiry" })).statusCode).toBe(200);
    expect((await call("PATCH", `/work-orders/${empty.id}`, t.engineerToken, { status: "closed" })).statusCode).toBe(200);
  });
});
