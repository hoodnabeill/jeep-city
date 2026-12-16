/** S6: the offline queue on the server side — repeats answer the first result (C2), replay keeps the over-issue rule (B8). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { egp, qty, uuidv7 } from "@jc/core";
import { auditLog, docLines, statements, stockMovements } from "../src/db/schema";
import { errorHandler } from "../src/errors";
import { level } from "../src/modules/stock";
import { currentSeq, safeSeq, type SeqMark } from "../src/modules/sync";
import { makeItem, makeWorkOrder, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });

type M = { id: string; method: "POST" | "PATCH" | "PUT" | "DELETE"; path: string; body?: unknown };
const push = (token: string, mutations: M[]) =>
  t.app.inject({ method: "POST", url: "/sync/push", headers: { authorization: `Bearer ${token}`, "x-device-id": "pc-s6" }, payload: { mutations } });
const post = (token: string, url: string, payload: unknown) => t.app.inject({ method: "POST", url, headers: t.as(token), payload: payload as object });

describe("a repeated write with the same body id answers the first result (C2)", () => {
  it("direct sale: the second call answers the same sale, sells nothing more", async () => {
    const part = await makeItem(t.db, { code: "S6-DS", name: "فلتر بنزين", type: "part", pricePt: egp(400) });
    await stockIn(t.db, part.variantId, 5, egp(200));
    const body = { id: uuidv7(), buyerName: "زبون", lines: [{ variantId: part.variantId, qtyMilli: qty(1) }], payments: [{ methodId: "cash", amountPt: egp(400) }] };
    const first = await post(t.adminToken, "/direct-sales", body);
    const again = await post(t.adminToken, "/direct-sales", body);
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(await t.db.select().from(docLines).where(eq(docLines.statementId, body.id))).toHaveLength(1);
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(4));
  });

  it("job line from the catalog (part issue with a line id): one line, stock taken once, same answer", async () => {
    const part = await makeItem(t.db, { code: "S6-PI", name: "بوجيه", type: "part", pricePt: egp(150), minMilli: qty(3) });
    await stockIn(t.db, part.variantId, 5, egp(80));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const body = { id: uuidv7(), variantId: part.variantId, qtyMilli: qty(2) };
    const first = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, body);
    const again = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, body);
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(first.json()).toMatchObject({ lineId: body.id, qtyAfterMilli: qty(3), lowStock: true });
    // A later issue of the same part does not change what the repeat answers.
    await post(t.engineerToken, `/work-orders/${wo.id}/lines`, { id: uuidv7(), variantId: part.variantId, qtyMilli: qty(1) });
    expect((await post(t.engineerToken, `/work-orders/${wo.id}/lines`, body)).json()).toEqual(first.json());
    expect(await t.db.select().from(docLines).where(eq(docLines.id, body.id))).toHaveLength(1);
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(2));
    // The same line id sent twice (a lost answer): one line, one stock movement.
    const lineId = uuidv7();
    const i1 = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, { variantId: part.variantId, qtyMilli: qty(1), id: lineId });
    const i2 = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, { variantId: part.variantId, qtyMilli: qty(1), id: lineId });
    expect([i1.statusCode, i2.statusCode]).toEqual([201, 201]);
    expect(i2.json()).toEqual(i1.json());
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(1));
    const moves = await t.db.select().from(stockMovements).where(and(eq(stockMovements.refId, lineId)));
    expect(moves).toHaveLength(1);
  });

  it("customer's own part and a free line: one line each, same answer", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const own = { id: uuidv7(), name: "بطارية العميل", qtyMilli: qty(1), customerSupplied: true };
    const a = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, own);
    const b = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, own);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(b.json()).toEqual(a.json());
    const free = { id: uuidv7(), category: "labor", name: "ضبط زوايا", qtyMilli: qty(1), unitPricePt: egp(300) };
    const c = await post(t.adminToken, `/work-orders/${wo.id}/lines`, free);
    const d = await post(t.adminToken, `/work-orders/${wo.id}/lines`, free);
    expect([c.statusCode, d.statusCode]).toEqual([201, 201]);
    expect(d.json()).toEqual(c.json());
    expect(await t.db.select().from(docLines).where(eq(docLines.workOrderId, wo.id))).toHaveLength(2);
  });

  it("a repeat on a job that was closed meanwhile still answers the first result", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const own = { id: uuidv7(), name: "مساحات العميل", qtyMilli: qty(1), customerSupplied: true };
    const a = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, own);
    await t.db.execute(sql`update work_orders set status = 'delivered' where id = ${wo.id}`);
    const b = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, own);
    expect(b.statusCode).toBe(201);
    expect(b.json()).toEqual(a.json());
  });

  it("the same body id sent again from the queue (a lost answer) is «ok», not a server error that blocks the queue", async () => {
    const part = await makeItem(t.db, { code: "S6-Q", name: "فلتر زيت", type: "part", pricePt: egp(120) });
    await stockIn(t.db, part.variantId, 3, egp(60));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const line = { id: uuidv7(), variantId: part.variantId, qtyMilli: qty(1) };
    expect((await post(t.engineerToken, `/work-orders/${wo.id}/lines`, line)).statusCode).toBe(201); // saved, answer lost
    const after = { id: uuidv7(), method: "PATCH" as const, path: `/work-orders/${wo.id}`, body: { complaint: "صوت فرامل" } };
    const r = await push(t.engineerToken, [{ id: uuidv7(), method: "POST", path: `/work-orders/${wo.id}/lines`, body: line }, after]);
    expect(r.json().results.map((x: { status: string }) => x.status)).toEqual(["ok", "ok"]);
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(2));
  });

  it("someone else's id is refused, not answered", async () => {
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const own = { id: uuidv7(), name: "كاوتش العميل", qtyMilli: qty(1), customerSupplied: true };
    await post(t.engineerToken, `/work-orders/${wo.id}/lines`, own);
    const r = await post(t.adminToken, `/work-orders/${wo.id}/lines`, own);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("foreign_id");
  });
});

describe("a refused write takes the writes that hang on it with it (C4)", () => {
  it("a customer refused as a duplicate: the car and the job made for him offline are refused at once, not retried", async () => {
    const mobile = "01009998877";
    expect((await post(t.engineerToken, "/customers", { id: uuidv7(), name: "عميل قديم", mobile })).statusCode).toBe(201);
    const c = uuidv7(), v = uuidv7(), w = uuidv7();
    const r = await push(t.engineerToken, [
      { id: uuidv7(), method: "POST", path: "/customers", body: { id: c, name: "عميل مكرر", mobile } },
      { id: uuidv7(), method: "POST", path: "/vehicles", body: { id: v, customerId: c, plateType: "private", plateLetters: "س ص ع", plateDigits: "4321", make: "Jeep", model: "Cherokee" } },
      { id: uuidv7(), method: "POST", path: "/work-orders", body: { id: w, vehicleId: v, odometerIn: 5000 } },
    ]);
    const res = r.json().results as { status: string; httpStatus: number; body: { error?: { message?: string } } }[];
    expect(res.map((x) => x.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(res[1].httpStatus).toBeLessThan(500);
    expect(res[1].body.error?.message).not.toContain("حدث خطأ في الخادم");
  });
});

describe("a link the database refuses says which way it broke (review of C4)", () => {
  const answer = (detail: string) => {
    const out: { status?: number; body?: { error: { code: string; message: string } } } = {};
    const reply = { status(c: number) { out.status = c; return reply; }, send(b: typeof out.body) { out.body = b; return reply; } };
    // As drizzle throws it: the driver's error in `cause`.
    const err = Object.assign(new Error("query failed"), { cause: Object.assign(new Error("fk"), { code: "23503", detail }) });
    errorHandler(err, { log: { error() {} } } as never, reply as never);
    return out;
  };
  it("pointing at a record the server does not have: missing_link", () => {
    const r = answer('Key (customer_id)=(0193) is not present in table "customers".');
    expect(r.status).toBe(422);
    expect(r.body?.error.code).toBe("missing_link");
  });
  it("deleting a record others still point at: in_use, not «something missing»", () => {
    const r = answer('Key (id)=(0193) is still referenced from table "staff_entries".');
    expect(r.status).toBe(409);
    expect(r.body?.error.code).toBe("in_use");
    expect(r.body?.error.message).not.toContain("مش موجودة");
  });
});

describe("taking more than the shelf holds through the queue (B8)", () => {
  it("an engineer is refused through /sync/push exactly as online", async () => {
    const part = await makeItem(t.db, { code: "S6-B8", name: "طرمبة بنزين", type: "part", pricePt: egp(2500) });
    await stockIn(t.db, part.variantId, 1, egp(1500));
    const wo = await makeWorkOrder(t.db, t.engineerId);
    const online = await post(t.engineerToken, `/work-orders/${wo.id}/lines`, { variantId: part.variantId, qtyMilli: qty(5) });
    expect(online.statusCode).toBe(409);
    const r = await push(t.engineerToken, [{ id: uuidv7(), method: "POST", path: `/work-orders/${wo.id}/lines`, body: { id: uuidv7(), variantId: part.variantId, qtyMilli: qty(5) } }]);
    expect(r.json().results[0]).toMatchObject({ status: "rejected", httpStatus: 409 });
    expect(r.json().results[0].body.error.code).toBe("not_enough_stock");
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(1));
    // A direct sale through the queue too.
    const sale = await push(t.engineerToken, [{ id: uuidv7(), method: "POST", path: "/direct-sales", body: { id: uuidv7(), buyerName: "زبون", lines: [{ variantId: part.variantId, qtyMilli: qty(2) }], payments: [{ methodId: "cash", amountPt: egp(5000) }] } }]);
    expect(sale.json().results[0]).toMatchObject({ status: "rejected", httpStatus: 409 });
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(1));
  });

  it("whoever holds the switch is accepted from the queue without a typed reason, and it is flagged", async () => {
    const part = await makeItem(t.db, { code: "S6-B8A", name: "كويل", type: "part", pricePt: egp(900) });
    await stockIn(t.db, part.variantId, 1, egp(500));
    const wo = await makeWorkOrder(t.db, t.adminId);
    const r = await push(t.adminToken, [{ id: uuidv7(), method: "POST", path: `/work-orders/${wo.id}/lines`, body: { id: uuidv7(), variantId: part.variantId, qtyMilli: qty(3) } }]);
    expect(r.json().results[0].status).toBe("ok");
    expect((await level(t.db, part.variantId)).qtyMilli).toBe(qty(-2));
    const flags = await t.db.select().from(auditLog).where(and(eq(auditLog.action, "stock.offline_over_issue"), eq(auditLog.entityId, part.variantId)));
    expect(flags).toHaveLength(1);
  });
});

describe("nothing else changed", () => {
  it("a statement still exists only once after the sale repeats", async () => {
    const n = (await t.db.select({ n: sql<number>`count(*)::int` }).from(statements).where(eq(statements.kind, "direct_sale")))[0].n;
    expect(n).toBe(1);
  });
});

describe("commit-safe pull cursor (C1; the real two-connection case is sync-cursor-pg.test.ts)", () => {
  it("takes the newest mark whose transactions have all ended, never below since, and forgets older marks", () => {
    const marks: SeqMark[] = [{ seq: 10, xid: 100n }, { seq: 20, xid: 105n }, { seq: 30, xid: 120n }];
    expect(safeSeq([...marks], 99n, 5)).toBe(5); // a transaction older than every mark is still open
    expect(safeSeq([...marks], 104n, 5)).toBe(10);
    expect(safeSeq([...marks], 119n, 25)).toBe(25); // never backwards
    const kept = [...marks];
    expect(safeSeq(kept, 200n, 0)).toBe(30);
    expect(kept).toEqual([{ seq: 30, xid: 120n }]);
  });

  it("every synced table takes its number after its transaction has an id (migration 0026)", async () => {
    const r = await t.db.execute(sql`select count(*)::int as n from information_schema.columns where table_schema = 'public' and column_name = 'server_seq' and column_default <> 'next_server_seq()'`);
    expect((r as unknown as { rows: { n: number }[] }).rows[0].n).toBe(0);
  });

  it("with nothing open a pull still reaches the latest change", async () => {
    await makeWorkOrder(t.db, t.engineerId);
    const r = (await t.app.inject({ method: "GET", url: "/sync/pull?since=0", headers: t.as(t.adminToken) })).json();
    expect(r.cursor).toBe(await currentSeq(t.db));
    expect(r.more).toBe(false);
    expect(r.held).toBe(false);
  });
});
