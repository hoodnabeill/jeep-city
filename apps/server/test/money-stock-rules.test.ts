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

describe("direct sale: the over-issue rule applies at the counter too", () => {
  it("refuses an engineer selling more than the shelf holds, asks an admin for a reason and audits it", async () => {
    const part = await makeItem(t.db, { code: "S3C-2", name: "حساس أكسجين", type: "part", pricePt: egp(100) });
    await stockIn(t.db, part.variantId, 1, egp(60));
    const sale = (qtyMilli: number, extra: object = {}) => ({ id: uuidv7(), lines: [{ variantId: part.variantId, qtyMilli }], payments: [{ methodId: "cash", amountPt: (qtyMilli / 1000) * egp(100) }], ...extra });

    const eng = await call("POST", "/direct-sales", t.engineerToken, sale(qty(50)));
    expect(eng.statusCode).toBe(409);
    expect(eng.json().error.code).toBe("not_enough_stock");
    expect((await call("POST", "/direct-sales", t.adminToken, sale(qty(3)))).statusCode).toBe(422);
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(1));

    const ok = await call("POST", "/direct-sales", t.adminToken, sale(qty(3), { reason: "القطع على الرف ومتسجلتش" }));
    expect(ok.statusCode).toBe(201);
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(-qty(2));
    const logged = await t.db.select().from(auditLog).where(and(eq(auditLog.action, "stock.over_issue"), eq(auditLog.entityId, part.variantId)));
    expect(logged).toHaveLength(1);
    expect(logged[0].after).toMatchObject({ statementId: ok.json().id, reason: "القطع على الرف ومتسجلتش" });

    // Within the shelf: unchanged for everyone.
    await stockIn(t.db, part.variantId, 5, egp(60));
    expect((await call("POST", "/direct-sales", t.engineerToken, sale(qty(2)))).statusCode).toBe(201);

    // An archived or stopped item cannot be sold.
    await t.db.update(itemVariants).set({ active: false }).where(eq(itemVariants.id, part.variantId));
    expect((await call("POST", "/direct-sales", t.adminToken, sale(qty(1)))).statusCode).toBe(404);
    await t.db.update(itemVariants).set({ active: true }).where(eq(itemVariants.id, part.variantId));
  });

  it("an admin edit that adds or raises a stocked line beyond the shelf is audited with the edit's reason", async () => {
    const part = await makeItem(t.db, { code: "S3C-3", name: "مساعد أمامي", type: "part", pricePt: egp(200) });
    await stockIn(t.db, part.variantId, 1, egp(120));
    const other = await makeItem(t.db, { code: "S3C-4", name: "جلبة مقص", type: "part", pricePt: egp(50) });
    await stockIn(t.db, other.variantId, 1, egp(30));
    const s = await call("POST", "/direct-sales", t.adminToken, { id: uuidv7(), lines: [{ variantId: other.variantId, qtyMilli: qty(1) }], payments: [{ methodId: "cash", amountPt: egp(50) }] });
    expect(s.statusCode).toBe(201);
    const id = s.json().id;
    const edit = await call("PATCH", `/statements/${id}`, t.adminToken, { expectedVersion: 1, reason: "العميل أخد مساعدين", lines: [{ variantId: part.variantId, qtyMilli: qty(2) }], payments: [{ methodId: "cash", amountPt: egp(450) }] });
    expect(edit.statusCode).toBe(200);
    const logged = await t.db.select().from(auditLog).where(and(eq(auditLog.action, "stock.over_issue"), eq(auditLog.entityId, part.variantId)));
    expect(logged).toHaveLength(1);
    expect(logged[0].after).toMatchObject({ statementId: id, reason: "العميل أخد مساعدين" });

    const [line] = await t.db.select().from(docLines).where(and(eq(docLines.statementId, id), eq(docLines.variantId, other.variantId)));
    const raise = await call("PATCH", `/statements/${id}`, t.adminToken, { expectedVersion: 2, reason: "جلبتين مش واحدة", lines: [{ id: line.id, qtyMilli: qty(3) }], payments: [{ methodId: "cash", amountPt: egp(550) }] });
    expect(raise.statusCode).toBe(200);
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.action, "stock.over_issue"), eq(auditLog.entityId, other.variantId)))).toHaveLength(1);
  });
});

describe("stock count: cancel never overwrites an approval", () => {
  it("approve and cancel at once leave one consistent outcome", async () => {
    const part = await makeItem(t.db, { code: "S3C-5", name: "فلتر هوا جرد", type: "part", pricePt: egp(80) });
    await stockIn(t.db, part.variantId, 4, egp(40));
    for (let round = 0; round < 6; round++) {
      const id = (await call("POST", "/stock-counts", t.adminToken, { note: `سباق ${round}` })).json().id as string;
      const onHand = (await level(t.db, part.variantId)).qtyMilli;
      expect((await call("PUT", `/stock-counts/${id}/lines`, t.adminToken, { variantId: part.variantId, countedQtyMilli: onHand + qty(1) })).statusCode).toBe(200);
      const [approve, cancel] = await Promise.all([call("POST", `/stock-counts/${id}/approve`, t.adminToken), call("POST", `/stock-counts/${id}/cancel`, t.adminToken)]);
      expect([approve.statusCode, cancel.statusCode].sort()).toEqual([200, 409]);
      const [c] = await t.db.select().from(stockCounts).where(eq(stockCounts.id, id));
      const moved = await t.db.select().from(stockMovements).where(and(eq(stockMovements.refType, "stock_count"), eq(stockMovements.refId, id)));
      expect(c.status).toBe(approve.statusCode === 200 ? "approved" : "cancelled");
      expect(moved).toHaveLength(c.status === "approved" ? 1 : 0);
    }
  });

  it("cancelling a count that is already approved is refused and changes nothing", async () => {
    const part = await makeItem(t.db, { code: "S3C-6", name: "بوجيه جرد", type: "part", pricePt: egp(30) });
    await stockIn(t.db, part.variantId, 2, egp(10));
    const id = (await call("POST", "/stock-counts", t.adminToken, { note: "بوجيهات" })).json().id as string;
    await call("PUT", `/stock-counts/${id}/lines`, t.adminToken, { variantId: part.variantId, countedQtyMilli: qty(1) });
    expect((await call("POST", `/stock-counts/${id}/approve`, t.adminToken)).statusCode).toBe(200);
    expect((await call("POST", `/stock-counts/${id}/cancel`, t.adminToken)).statusCode).toBe(409);
    const [c] = await t.db.select().from(stockCounts).where(eq(stockCounts.id, id));
    expect(c.status).toBe("approved");
  });
});

describe("purchases: paying from the drawer needs cash.manage", () => {
  it("refuses a paid or part-paid purchase from a user without cash.manage; on credit still works", async () => {
    const perms = [...roleDefaults("engineer").filter((p) => p !== "cash.manage"), "supplier.manage"];
    expect((await call("PATCH", `/users/${t.engineerId}`, t.adminToken, { permissions: perms })).statusCode).toBe(200);
    const sup = await call("POST", "/suppliers", t.adminToken, { name: "مورد الكاش" });
    expect(sup.statusCode).toBe(201);
    const part = await makeItem(t.db, { code: "S3C-7", name: "كاوتش", type: "part", pricePt: egp(10) });
    const buy = (payment: string, extra: object = {}) => call("POST", "/purchases", t.engineerToken, { id: uuidv7(), supplierId: sup.json().id, purchaseDate: cairo(new Date()), payment, lines: [{ variantId: part.variantId, qtyMilli: qty(1), unitCostPt: egp(100) }], ...extra });
    const before = await t.db.select().from(cashMovements);

    expect((await buy("paid")).statusCode).toBe(403);
    expect((await buy("partial", { paidPt: egp(40) })).statusCode).toBe(403);
    expect(await t.db.select().from(cashMovements)).toHaveLength(before.length);
    expect((await buy("credit")).statusCode).toBe(201);
    expect((await call("POST", "/purchases", t.adminToken, { id: uuidv7(), supplierId: sup.json().id, purchaseDate: cairo(new Date()), payment: "paid", lines: [{ variantId: part.variantId, qtyMilli: qty(1), unitCostPt: egp(100) }] })).statusCode).toBe(201);
    await call("PATCH", `/users/${t.engineerId}`, t.adminToken, { permissions: null });
  });
});
