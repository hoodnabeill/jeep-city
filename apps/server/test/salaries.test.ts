/** Salaries (Phase D): the sheet, paying, cancelling, and what they do to cash, «عليه» and profit. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { egp, uuidv7 } from "@jc/core";
import { auditLog, cashMovements, employees, salaryPayments } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PATCH", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
const month = today.slice(0, 7);
const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
const fileOf = async (id: string) => (await call("GET", `/employees/${id}`, t.adminToken)).json();
const sheet = async (id: string) => (await call("GET", `/reports/payroll?from=${month}-01&to=${last}`, t.adminToken)).json().rows.find((r: { employeeId: string }) => r.employeeId === id);
const expenses = async () => (await call("GET", `/reports/sales?from=${today}&to=${today}`, t.adminToken)).json().summary.expensesPt as number;
const movements = (refId: string) => t.db.select().from(cashMovements).where(eq(cashMovements.refId, refId));

let id: string;

describe("salaries", () => {
  it("keeps engineers out", async () => {
    const [mine] = await t.db.select().from(employees).where(eq(employees.userId, t.engineerId));
    expect((await call("POST", "/staff/salaries", t.engineerToken, { employeeId: mine.id, month })).statusCode).toBe(403);
    expect((await call("POST", `/staff/salaries/${uuidv7()}/reverse`, t.engineerToken, {})).statusCode).toBe(403);
    expect((await call("GET", `/reports/payroll?from=${month}-01&to=${last}`, t.engineerToken)).statusCode).toBe(403);
  });

  it("computes the sheet, pays, and moves the money", async () => {
    id = (await call("POST", "/employees", t.adminToken, { name: "كريم المحاسب", job: "محاسب", baseSalaryPt: egp(6000) })).json().id;
    const entry = (body: object) => call("POST", "/staff/entries", t.adminToken, { employeeId: id, ...body });
    await entry({ kind: "debt", amountPt: egp(1500), at: "2026-01-05" });
    await entry({ kind: "advance", amountPt: egp(1000), fromCash: true });
    await entry({ kind: "deduction", amountPt: egp(200) });
    await call("POST", "/bonuses", t.adminToken, { employeeId: id, amountPt: egp(500), reason: "حافز" });

    expect(await sheet(id)).toMatchObject({ basePt: egp(6000), bonusPt: egp(500), deductionPt: egp(200), monthAdvancePt: egp(1000), owedPt: egp(2500), advancePt: egp(1000), debtPt: 0, netPt: egp(5300), paymentId: null, changedAfterPay: 0 });
    const list = (await call("GET", "/reports", t.adminToken)).json() as { id: string }[];
    expect(list.map((r) => r.id)).not.toContain("payroll");
    const rep = (await call("GET", `/reports/payroll?from=${month}-01&to=${last}`, t.adminToken)).json();
    expect(rep.totals.netPt).toBe(egp(5300));
    expect(rep.columns.find((c: { key: string }) => c.key === "netPt").label).toBe("الصافي");

    const before = await expenses();
    const paid = await call("POST", "/staff/salaries", t.adminToken, { employeeId: id, month, advancePt: egp(1000), debtPt: egp(300) });
    expect(paid.statusCode).toBe(201);
    expect(paid.json().netPt).toBe(egp(5000));
    const f = await fileOf(id);
    expect(f.owedPt).toBe(egp(1200));
    expect(f.ledger.at(-1)).toMatchObject({ kind: "repayment", amountPt: egp(1300), balancePt: egp(1200), salaryId: paid.json().id });
    expect(await movements(paid.json().id)).toMatchObject([{ amountPt: -egp(5000), kind: "salary", refType: "salary_payment" }]);
    expect(await expenses()).toBe(before + egp(5800));
    expect(await t.db.select().from(auditLog).where(and(eq(auditLog.action, "staff.salary"), eq(auditLog.entityId, paid.json().id)))).toHaveLength(1);
    expect(await sheet(id)).toMatchObject({ paymentId: paid.json().id, netPt: egp(5000), debtPt: egp(300), advancePt: egp(1000), owedPt: egp(1200) });
    const exp = (await call("GET", `/reports/expenses?from=${today}&to=${today}`, t.adminToken)).json();
    expect(exp.rows).toContainEqual({ category: "المرتبات", count: 1, amount: egp(5800) });
    // The daily report shows the net paid as an outflow; the repayment the salary wrote is part of it, not «سداد من الموظفين».
    const daily = (await call("GET", `/reports/daily?from=${today}&to=${today}`, t.adminToken)).json().rows as { section: string; item: string }[];
    expect(daily).toContainEqual({ section: "المصروفات والمدفوعات", item: "المرتبات", count: 1, amount: egp(5000) });
    expect(daily.filter((r) => r.item.startsWith("سداد من الموظفين"))).toEqual([]);

    // A bonus after the payment flags the row; the saved amounts stay.
    await call("POST", "/bonuses", t.adminToken, { employeeId: id, amountPt: egp(10), reason: "بعد القبض" });
    expect(await sheet(id)).toMatchObject({ changedAfterPay: 1, bonusPt: egp(500), netPt: egp(5000) });

    expect((await call("POST", "/staff/salaries", t.adminToken, { employeeId: id, month })).statusCode).toBe(409);
  });

  it("refuses a net below 0 and more than «عليه»", async () => {
    const small = (await call("POST", "/employees", t.adminToken, { name: "نور", baseSalaryPt: egp(100) })).json().id;
    await call("POST", "/staff/entries", t.adminToken, { employeeId: small, kind: "debt", amountPt: egp(500) });
    const r = await call("POST", "/staff/salaries", t.adminToken, { employeeId: small, month, advancePt: 0, debtPt: egp(200) });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.message).toBe("الخصومات أكبر من المرتب. قلّل خصم السلف أو القسط.");
    expect((await call("POST", "/staff/salaries", t.adminToken, { employeeId: small, month, advancePt: 0, debtPt: egp(600) })).statusCode).toBe(422);
    expect((await call("POST", "/staff/salaries", t.adminToken, { employeeId: small, month, advancePt: -1, debtPt: 0 })).statusCode).toBe(422);
    // A net of exactly 0 is allowed and takes no cash.
    const zero = await call("POST", "/staff/salaries", t.adminToken, { employeeId: small, month, advancePt: 0, debtPt: egp(100) });
    expect(zero.statusCode).toBe(201);
    expect(await movements(zero.json().id)).toHaveLength(0);
  });

  it("cancels once, gives everything back, and lets the month be paid again", async () => {
    const [p] = await t.db.select().from(salaryPayments).where(eq(salaryPayments.employeeId, id));
    const before = await expenses();
    const r = await call("POST", `/staff/salaries/${p.id}/reverse`, t.adminToken, { note: "غلط" });
    expect(r.statusCode).toBe(201);
    expect(await expenses()).toBe(before - egp(5800));
    expect((await fileOf(id)).owedPt).toBe(egp(2500));
    expect(await movements(r.json().id)).toMatchObject([{ amountPt: egp(5000), kind: "salary" }]);
    expect((await fileOf(id)).ledger.at(-1)).toMatchObject({ kind: "debt", amountPt: egp(1300), balancePt: egp(2500) });
    expect(await sheet(id)).toMatchObject({ paymentId: null });
    expect(await t.db.select().from(auditLog).where(eq(auditLog.action, "staff.salary.reverse"))).toHaveLength(1);

    // The cancelled payment leaves the expenses report; only نور's payment (base 100) is left, then none.
    const salLine = async () => (await call("GET", `/reports/expenses?from=${today}&to=${today}`, t.adminToken)).json().rows.find((x: { category: string }) => x.category === "المرتبات");
    expect(await salLine()).toEqual({ category: "المرتبات", count: 1, amount: egp(100) });
    const [zero] = await t.db.select().from(salaryPayments).where(eq(salaryPayments.basePt, egp(100)));
    expect((await call("POST", `/staff/salaries/${zero.id}/reverse`, t.adminToken, {})).statusCode).toBe(201);
    expect(await salLine()).toBeUndefined();

    expect((await call("POST", `/staff/salaries/${p.id}/reverse`, t.adminToken, {})).statusCode).toBe(409);
    expect((await call("POST", `/staff/salaries/${r.json().id}/reverse`, t.adminToken, {})).statusCode).toBe(422);
    expect((await call("POST", `/staff/salaries/${uuidv7()}/reverse`, t.adminToken, {})).statusCode).toBe(404);
    expect((await call("POST", "/staff/salaries", t.adminToken, { employeeId: id, month, advancePt: egp(1000), debtPt: 0 })).statusCode).toBe(201);
  });

  it("pays someone who repaid more than he owed, takes backdated cash today, and refuses a stopped file, a future month or a future date", async () => {
    const over = (await call("POST", "/employees", t.adminToken, { name: "سعيد", baseSalaryPt: egp(3000) })).json().id;
    await call("POST", "/staff/entries", t.adminToken, { employeeId: over, kind: "debt", amountPt: egp(100) });
    await call("POST", "/staff/entries", t.adminToken, { employeeId: over, kind: "repayment", amountPt: egp(150) });
    expect((await fileOf(over)).owedPt).toBe(-egp(50));
    expect(await sheet(over)).toMatchObject({ advancePt: 0, netPt: egp(3000) });

    const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
    const next = `${m === 12 ? y + 1 : y}-${String((m % 12) + 1).padStart(2, "0")}`;
    expect((await call("POST", "/staff/salaries", t.adminToken, { employeeId: over, month: next })).statusCode).toBe(422);
    await call("PATCH", `/employees/${over}`, t.adminToken, { active: false });
    const off = await call("POST", "/staff/salaries", t.adminToken, { employeeId: over, month });
    expect(off.statusCode).toBe(422);
    expect(off.json().error.message).toBe("الموظف ده موقوف. شغّله من ملفه الأول.");
    await call("PATCH", `/employees/${over}`, t.adminToken, { active: true });
    const later = await call("POST", "/staff/salaries", t.adminToken, { employeeId: over, month, paidAt: `${next}-01` });
    expect(later.statusCode).toBe(422);
    expect(later.json().error.message).toBe("تاريخ القبض لسه مجاش.");

    const r = await call("POST", "/staff/salaries", t.adminToken, { employeeId: over, month, advancePt: 0, debtPt: 0, paidAt: "2026-01-15" });
    expect(r.statusCode).toBe(201);
    expect(r.json().netPt).toBe(egp(3000));
    const [p] = await t.db.select().from(salaryPayments).where(eq(salaryPayments.id, r.json().id));
    expect(p.paidAt.toISOString().slice(0, 10)).toBe("2026-01-15");
    const [c] = await movements(r.json().id);
    expect(c.amountPt).toBe(-egp(3000));
    expect(Date.now() - c.movedAt.getTime()).toBeLessThan(60_000);
  });
  it("keeps a paid month on the sheet and in the totals after the file is turned off", async () => {
    const who = (await call("POST", "/employees", t.adminToken, { name: "هاني", baseSalaryPt: egp(1000) })).json().id;
    expect((await call("POST", "/staff/salaries", t.adminToken, { employeeId: who, month, advancePt: 0, debtPt: 0 })).statusCode).toBe(201);
    const total = async () => (await call("GET", `/reports/payroll?from=${month}-01&to=${last}`, t.adminToken)).json().totals.netPt;
    const before = await total();
    await call("PATCH", `/employees/${who}`, t.adminToken, { active: false });
    expect(await sheet(who)).toMatchObject({ netPt: egp(1000) });
    expect(await total()).toBe(before);
  });
});
