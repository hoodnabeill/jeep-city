/** Offline (Phase F): every money and stock write carries a body id and is applied once; /sync/push stops at a retry and takes over stale claims. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { egp, qty, uuidv7 } from "@jc/core";
import { createUser } from "../src/bootstrap";
import {
  auditLog, cashMovements, customerLedger, expenses, items, itemVariants, numberSeries, payments, purchaseLines, purchases, salaryPayments,
  staffEntries, stockMovements, supplierLedger, syncMutations, users,
} from "../src/db/schema";
import { once } from "../src/modules/repeat";
import { level, onHandFromLedger } from "../src/modules/stock";
import { makeItem, setup, stockIn } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
let other = ""; // a second admin, for foreign ids
const f = { customer: "", supplier: "", category: "", employee: "", variant: "" };
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
const month = today.slice(0, 7);

type M = { id: string; method: "POST" | "PATCH" | "PUT" | "DELETE"; path: string; body?: unknown };
const call = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const push = async (token: string, mutations: M[]) => (await t.app.inject({ method: "POST", url: "/sync/push", headers: t.as(token), payload: { mutations } })).json().results as { id: string; status: string; httpStatus: number; body: any }[];
const mut = (method: M["method"], path: string, body?: unknown): M => ({ id: uuidv7(), method, path, body });
/** Rows of a table matching a condition. */
const count = async (table: any, where: any) => (await t.db.select().from(table).where(where)).length;
/** Sends the same write twice; the repeat must add no audit or activity row at all (activity rows land in onResponse, so wait a moment). */
const twice = async (url: string, body: object) => {
  const first = await call("POST", url, t.adminToken, body);
  await new Promise((r) => setTimeout(r, 100));
  const before = (await t.db.select().from(auditLog)).length;
  const second = await call("POST", url, t.adminToken, body);
  await new Promise((r) => setTimeout(r, 100));
  expect((await t.db.select().from(auditLog)).length).toBe(before);
  return [first, second];
};

beforeAll(async () => {
  t = await setup();
  await createUser(t.db, { username: "samy", displayName: "سامي الإدارة", role: "admin", password: "admin-pass-456" });
  other = (await t.login({ username: "samy", password: "admin-pass-456" }, "10.7.0.9")).accessToken;
  f.customer = (await call("POST", "/customers", t.adminToken, { name: "عميل عليه فلوس", openingBalancePt: egp(1000) })).json().id;
  f.supplier = (await call("POST", "/suppliers", t.adminToken, { name: "مورد التجربة" })).json().id;
  f.category = (await call("POST", "/expense-categories", t.adminToken, { name: "نثريات" })).json().id;
  f.employee = (await call("POST", "/employees", t.adminToken, { name: "موظف التجربة", baseSalaryPt: egp(5000) })).json().id;
  f.variant = (await makeItem(t.db, { code: "OFF-1", name: "فلتر زيت تجربة", type: "part", pricePt: egp(300) })).variantId;
  await stockIn(t.db, f.variant, 10, egp(200));
});
afterAll(async () => { await t.close(); });

describe("1. each money and stock write sent twice with the same body id writes once", () => {
  it("cash movement", async () => {
    const id = uuidv7();
    const [a, b] = await twice("/cash/movements", { id, kind: "deposit", amountPt: egp(50), note: "إيداع تجربة" });
    expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
    expect([a.json().id, b.json().id]).toEqual([id, id]);
    expect(await count(cashMovements, eq(cashMovements.id, id))).toBe(1);
    expect(await count(auditLog, eq(auditLog.entityId, id))).toBe(1); // no generic activity row for the repeat either
  });

  it("expense", async () => {
    const id = uuidv7();
    const [a, b] = await twice("/expenses", { id, categoryId: f.category, amountPt: egp(120) });
    expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
    expect(b.json().id).toBe(id);
    expect(await count(expenses, eq(expenses.id, id))).toBe(1);
    expect(await count(cashMovements, eq(cashMovements.refId, id))).toBe(1);
    expect(await count(auditLog, eq(auditLog.entityId, id))).toBe(1);
  });

  it("customer debt payment", async () => {
    const id = uuidv7();
    const [a, b] = await twice(`/customers/${f.customer}/payments`, { id, methodId: "cash", amountPt: egp(100) });
    expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
    expect(a.json()).toEqual({ id, balancePt: egp(900) });
    expect(b.json()).toEqual({ id, balancePt: egp(900) });
    expect(await count(payments, eq(payments.id, id))).toBe(1);
    expect(await count(customerLedger, eq(customerLedger.refId, id))).toBe(1);
    expect(await count(cashMovements, eq(cashMovements.refId, id))).toBe(1);
  });

  it("supplier payment", async () => {
    const id = uuidv7();
    const [a, b] = await twice(`/suppliers/${f.supplier}/payments`, { id, methodId: "cash", amountPt: egp(70) });
    expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
    expect(b.json().balancePt).toBe(a.json().balancePt);
    const [row] = await t.db.select().from(supplierLedger).where(eq(supplierLedger.id, id));
    expect(row).toMatchObject({ kind: "payment", amountPt: -egp(70) });
    expect(await count(supplierLedger, and(eq(supplierLedger.supplierId, f.supplier), eq(supplierLedger.kind, "payment")))).toBe(1);
    expect(await count(cashMovements, eq(cashMovements.refId, row.refId!))).toBe(1);
  });

  it("staff entry", async () => {
    const id = uuidv7();
    const [a, b] = await twice("/staff/entries", { id, employeeId: f.employee, kind: "advance", amountPt: egp(200), fromCash: true });
    expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
    expect(b.json().id).toBe(id);
    expect(await count(staffEntries, eq(staffEntries.id, id))).toBe(1);
    expect(await count(cashMovements, eq(cashMovements.refId, id))).toBe(1);
  });

  it("salary payment (and its replay after the month is paid)", async () => {
    const id = uuidv7();
    const [a, b] = await twice("/staff/salaries", { id, employeeId: f.employee, month, advancePt: egp(200) });
    expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
    expect(a.json()).toEqual({ id, netPt: egp(4800) });
    expect(b.json()).toEqual({ id, netPt: egp(4800) });
    expect(await count(salaryPayments, eq(salaryPayments.id, id))).toBe(1);
    expect(await count(staffEntries, eq(staffEntries.salaryId, id))).toBe(1);
    expect(await count(cashMovements, eq(cashMovements.refId, id))).toBe(1);
    // A new id for the same month is still refused.
    const again = await call("POST", "/staff/salaries", t.adminToken, { id: uuidv7(), employeeId: f.employee, month });
    expect(again.json().error.code).toBe("salary_paid");
  });

  it("stock adjustment", async () => {
    const id = uuidv7();
    const before = (await level(t.db, f.variant)).qtyMilli;
    const [a, b] = await twice("/stock/adjust", { id, variantId: f.variant, qtyMilli: qty(1), reason: "تسوية تجربة" });
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(a.json().movementId).toBe(id);
    expect(b.json()).toEqual(a.json());
    expect(await count(stockMovements, eq(stockMovements.id, id))).toBe(1);
    expect((await level(t.db, f.variant)).qtyMilli).toBe(before + qty(1));
  });

  it("purchase and purchase return", async () => {
    for (const [url, extra] of [["/purchases", { payment: "paid" }], ["/purchase-returns", { refund: "cash", reason: "قطعة معيبة" }]] as const) {
      const id = uuidv7();
      const body = { id, supplierId: f.supplier, purchaseDate: today, ...extra, lines: [{ variantId: f.variant, qtyMilli: qty(2), unitCostPt: egp(200) }] };
      const before = (await level(t.db, f.variant)).qtyMilli;
      const [a, b] = await twice(url, body);
      expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
      expect(b.json()).toEqual(a.json());
      expect(await count(purchases, eq(purchases.id, id))).toBe(1);
      expect(await count(purchaseLines, eq(purchaseLines.purchaseId, id))).toBe(1);
      expect(await count(stockMovements, eq(stockMovements.refId, id))).toBe(1);
      expect(await count(cashMovements, eq(cashMovements.refId, id))).toBe(1);
      expect((await level(t.db, f.variant)).qtyMilli).toBe(before + (url === "/purchases" ? qty(2) : -qty(2)));
    }
  });

  it("new item", async () => {
    const id = uuidv7();
    const [a, b] = await twice("/items", { id, code: "OFF-NEW", nameAr: "صنف من غير نت", type: "part", unit: "قطعة", variants: [{ sellPricePt: egp(50) }] });
    expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
    expect(b.json().id).toBe(id);
    expect(await count(items, eq(items.id, id))).toBe(1);
    expect(await count(itemVariants, eq(itemVariants.itemId, id))).toBe(1);
  });
});

describe("repeats across mutations, users and races", () => {
  it("2. the same body id under two mutation ids writes one row; both results are ok", async () => {
    const id = uuidv7();
    const body = { id, kind: "withdrawal", amountPt: egp(30), note: "سحب تجربة" };
    const r = await push(t.adminToken, [mut("POST", "/cash/movements", body), mut("POST", "/cash/movements", body)]);
    expect(r.map((x) => x.status)).toEqual(["ok", "ok"]);
    expect(r[1].body.id).toBe(id);
    expect(await count(cashMovements, eq(cashMovements.id, id))).toBe(1);
  });

  it("3. a replay after the state changed returns the first answer", async () => {
    // Customer payment after the debt reached 0.
    const pay = { id: uuidv7(), methodId: "cash", amountPt: egp(900) };
    expect((await call("POST", `/customers/${f.customer}/payments`, t.adminToken, pay)).json().balancePt).toBe(0);
    const again = await call("POST", `/customers/${f.customer}/payments`, t.adminToken, pay);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ id: pay.id, balancePt: 0 });
    // Purchase return after the stock fell.
    const ret = { id: uuidv7(), supplierId: f.supplier, purchaseDate: today, refund: "credit", reason: "مرتجع تجربة", lines: [{ variantId: f.variant, qtyMilli: qty(2), unitCostPt: egp(200) }] };
    const first = await call("POST", "/purchase-returns", t.adminToken, ret);
    expect(first.statusCode).toBe(201);
    const left = (await level(t.db, f.variant)).qtyMilli;
    await call("POST", "/stock/adjust", t.adminToken, { variantId: f.variant, qtyMilli: -left, reason: "المخزن فضي" });
    const replay = await call("POST", "/purchase-returns", t.adminToken, ret);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());
    await call("POST", "/stock/adjust", t.adminToken, { variantId: f.variant, qtyMilli: qty(10), reason: "رجوع المخزن" });
  });

  it("4. a body id another user made is refused with 409 foreign_id", async () => {
    const id = uuidv7();
    await call("POST", "/cash/movements", t.adminToken, { id, kind: "deposit", amountPt: egp(10), note: "إيداع أحمد" });
    const r = await call("POST", "/cash/movements", other, { id, kind: "deposit", amountPt: egp(10), note: "إيداع سامي" });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("foreign_id");
    expect(await count(cashMovements, eq(cashMovements.id, id))).toBe(1);
  });

  it("5. two identical requests at the same time write one row and neither answers 500", async () => {
    const id = uuidv7();
    const body = { id, categoryId: f.category, amountPt: egp(15) };
    const rs = await Promise.all([call("POST", "/expenses", t.adminToken, body), call("POST", "/expenses", t.adminToken, body)]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    expect(await count(expenses, eq(expenses.id, id))).toBe(1);
    expect(await count(cashMovements, eq(cashMovements.refId, id))).toBe(1);
  });
});

describe("once(): the loser of a real-Postgres race answers as a repeat", () => {
  // PGlite runs transactions one at a time, so fake the race: the "other request" commits the row, then this one fails.
  const racing = (row?: { id: string; createdBy: string }) => Object.assign(Object.create(t.db), {
    transaction: async () => {
      if (row) await t.db.insert(cashMovements).values({ ...row, amountPt: 1, kind: "deposit", movedAt: new Date() });
      throw Object.assign(new Error("duplicate key"), { code: "23505" });
    },
  }) as typeof t.db;
  const run = async () => ({ id: "never" });

  it("same user: the repeat answer; another user: foreign_id; no row: the original error", async () => {
    const id = uuidv7();
    expect(await once(racing({ id, createdBy: t.adminId }), { ...t.admin }, cashMovements, id, run, (r) => ({ id: r.id }))).toEqual({ repeat: true, body: { id } });
    const theirs = uuidv7();
    await expect(once(racing({ id: theirs, createdBy: t.engineerId }), { ...t.admin }, cashMovements, theirs, run, (r) => ({ id: r.id }))).rejects.toMatchObject({ code: "foreign_id" });
    await expect(once(racing(), { ...t.admin }, cashMovements, uuidv7(), run, (r) => ({ id: r.id }))).rejects.toMatchObject({ message: "duplicate key" });
  });
});

describe("/sync/push order and stale claims", () => {
  it("6. a retry stops the batch; a later push runs the rest in order", async () => {
    const [series] = await t.db.select().from(numberSeries).where(eq(numberSeries.series, "purchase"));
    await t.db.delete(numberSeries).where(eq(numberSeries.series, "purchase")); // nextNumber now answers 500
    const purchaseId = uuidv7(), expenseId = uuidv7();
    const batch = [
      mut("POST", "/cash/movements", { id: uuidv7(), kind: "deposit", amountPt: egp(5), note: "قبل" }),
      mut("POST", "/purchases", { id: purchaseId, supplierId: f.supplier, purchaseDate: today, payment: "credit", lines: [{ variantId: f.variant, qtyMilli: qty(1), unitCostPt: egp(200) }] }),
      mut("POST", "/expenses", { id: expenseId, categoryId: f.category, amountPt: egp(7) }),
    ];
    const r1 = await push(t.adminToken, batch);
    expect(r1.map((x) => x.status)).toEqual(["ok", "retry", "retry"]);
    expect(await count(expenses, eq(expenses.id, expenseId))).toBe(0);
    expect(await count(syncMutations, eq(syncMutations.mutationId, batch[2].id))).toBe(0);
    expect(await count(syncMutations, eq(syncMutations.mutationId, batch[1].id))).toBe(0);
    await t.db.insert(numberSeries).values(series);
    const r2 = await push(t.adminToken, batch.slice(1));
    expect(r2.map((x) => x.status)).toEqual(["ok", "ok"]);
    const [p] = await t.db.select().from(purchases).where(eq(purchases.id, purchaseId));
    const [e] = await t.db.select().from(expenses).where(eq(expenses.id, expenseId));
    expect(p.serverSeq).toBeLessThan(e.serverSeq);
  });

  it("a claim another push holds right now answers retry and stops the batch", async () => {
    const busy = mut("POST", "/expenses", { id: uuidv7(), categoryId: f.category, amountPt: egp(3) });
    const next = mut("POST", "/expenses", { id: uuidv7(), categoryId: f.category, amountPt: egp(4) });
    await t.db.insert(syncMutations).values({ mutationId: busy.id, userId: t.adminId, result: null });
    expect((await push(t.adminToken, [busy, next])).map((x) => x.status)).toEqual(["retry", "retry"]);
    expect(await count(expenses, eq(expenses.id, (next.body as { id: string }).id))).toBe(0);
  });

  it("7. a stale claim with a body id runs again and writes nothing new; a stale ± scan is refused", async () => {
    const id = uuidv7();
    const body = { id, kind: "deposit", amountPt: egp(40), note: "اتسجل قبل ما الخادم يقع" };
    await call("POST", "/cash/movements", t.adminToken, body); // committed, but the push never stored its result
    const m = mut("POST", "/cash/movements", body);
    const old = new Date(Date.now() - 3 * 60_000);
    await t.db.insert(syncMutations).values({ mutationId: m.id, userId: t.adminId, result: null, at: old });
    const [r] = await push(t.adminToken, [m]);
    expect(r).toMatchObject({ status: "ok", httpStatus: 200 });
    expect(await count(cashMovements, eq(cashMovements.id, id))).toBe(1);

    const countId = (await call("POST", "/stock-counts", t.adminToken, { note: "رف تجربة" })).json().id;
    const scan = mut("POST", `/stock-counts/${countId}/scan`, { variantId: f.variant, delta: 1 });
    await t.db.insert(syncMutations).values({ mutationId: scan.id, userId: t.adminId, result: null, at: old });
    const [s] = await push(t.adminToken, [scan]);
    expect(s.status).toBe("rejected");
    expect(s.body.error.message).toBe("مش معروف إذا كان التغيير ده اتسجّل. راجعه على الشاشة قبل ما تعمله تاني.");
    expect((await call("GET", `/stock-counts/${countId}`, t.adminToken)).json().lines.find((l: { variantId: string }) => l.variantId === f.variant)?.countedQtyMilli ?? null).toBe(null);
  });

  it("8. a rename replays; a role or permissions change is not replayable", async () => {
    const [r1, r2, r3] = await push(t.adminToken, [
      mut("PATCH", `/users/${t.engineerId}`, { displayName: "محمود الجديد" }),
      mut("PATCH", `/users/${t.engineerId}`, { displayName: "محمود", role: "admin" }),
      mut("PATCH", `/users/${t.engineerId}`, { permissions: ["cash.manage"] }),
    ]);
    expect(r1.status).toBe("ok");
    expect(r2.body.error.code).toBe("not_replayable");
    expect(r3.body.error.code).toBe("not_replayable");
    const [u] = await t.db.select().from(users).where(eq(users.id, t.engineerId));
    expect(u).toMatchObject({ displayName: "محمود الجديد", role: "engineer" });
  });
});

describe("9, 10, 13. conflicts, stock after replay, permissions", () => {
  it("9. conflicts are refused with Arabic messages", async () => {
    const countId = (await call("POST", "/stock-counts", t.adminToken, { note: "جرد هيتقفل" })).json().id;
    await call("POST", `/stock-counts/${countId}/approve`, t.adminToken, {});
    const otherEmp = (await call("POST", "/employees", t.adminToken, { name: "موظف الصافي", baseSalaryPt: egp(3000) })).json().id;
    const [line, over, net, code] = await push(t.adminToken, [
      mut("PUT", `/stock-counts/${countId}/lines`, { variantId: f.variant, countedQtyMilli: qty(4) }),
      mut("POST", `/customers/${f.customer}/payments`, { id: uuidv7(), methodId: "cash", amountPt: egp(1) }),
      mut("POST", "/staff/salaries", { id: uuidv7(), employeeId: otherEmp, month, netPt: egp(2500) }),
      mut("POST", "/items", { id: uuidv7(), code: "OFF-1", nameAr: "كود مكرر", type: "part", unit: "قطعة", variants: [{ sellPricePt: 100 }] }),
    ]);
    expect(line).toMatchObject({ status: "rejected", httpStatus: 409 });
    expect(line.body.error.message).toContain("الجرد ده اتقفل");
    expect(over).toMatchObject({ status: "rejected", httpStatus: 422 });
    expect(over.body.error.message).toBe("المبلغ أكبر من مديونية العميل.");
    expect(net).toMatchObject({ status: "rejected", httpStatus: 409 });
    expect(net.body.error).toMatchObject({ code: "net_changed", details: { sentPt: egp(2500), netPt: egp(3000) } });
    expect(net.body.error.message).toBe("الصافي اتغير: كان 2,500 ج وبقى 3,000 ج. افتح الشيت تاني.");
    expect(code).toMatchObject({ status: "rejected", httpStatus: 409 });
    expect(code.body.error.message).toContain("مستخدم");
    expect(await count(salaryPayments, eq(salaryPayments.employeeId, otherEmp))).toBe(0);
  });

  it("10. after a replayed purchase, return and adjustment, /sync/pull gives the server's stock level", async () => {
    const r = await push(t.adminToken, [
      mut("POST", "/purchases", { id: uuidv7(), supplierId: f.supplier, purchaseDate: today, payment: "credit", lines: [{ variantId: f.variant, qtyMilli: qty(5), unitCostPt: egp(210) }] }),
      mut("POST", "/purchase-returns", { id: uuidv7(), supplierId: f.supplier, purchaseDate: today, refund: "credit", reason: "زيادة", lines: [{ variantId: f.variant, qtyMilli: qty(1), unitCostPt: egp(210) }] }),
      mut("POST", "/stock/adjust", { id: uuidv7(), variantId: f.variant, qtyMilli: -qty(2), reason: "كسر" }),
    ]);
    expect(r.map((x) => x.status)).toEqual(["ok", "ok", "ok"]);
    const pulled = (await call("GET", "/sync/pull?since=0", t.adminToken)).json().rows.stockLevels.find((s: { variantId: string }) => s.variantId === f.variant);
    expect(pulled.qtyMilli).toBe(await onHandFromLedger(t.db, f.variant));
  });

  it("13. an engineer's queued money write is refused at replay with the permission message", async () => {
    const id = uuidv7();
    const [r] = await push(t.engineerToken, [mut("POST", "/cash/movements", { id, kind: "deposit", amountPt: egp(10), note: "من مهندس" })]);
    expect(r).toMatchObject({ status: "rejected", httpStatus: 403 });
    expect(r.body.error.code).toBe("forbidden");
    expect(r.body.error.message.length).toBeGreaterThan(5);
    expect(await count(cashMovements, eq(cashMovements.id, id))).toBe(0);
  });
});
