/** Staff: advances and debts add to what a person owes, repayments take from it, expenses hit profit, and the performance report moved to staff.manage. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { egp } from "@jc/core";
import { cashMovements, staffEntries } from "../src/db/schema";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PATCH", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
const month = today.slice(0, 7);

describe("staff", () => {
  it("keeps engineers out and the performance report off the general report list", async () => {
    expect((await call("GET", `/staff?month=${month}`, t.engineerToken)).statusCode).toBe(403);
    const list = (await call("GET", "/reports", t.adminToken)).json() as { id: string }[];
    expect(list.map((r) => r.id)).not.toContain("people");
    expect((await call("GET", `/reports/people?from=${today}&to=${today}`, t.adminToken)).statusCode).toBe(200);
    expect((await call("GET", `/reports/people?from=${today}&to=${today}`, t.engineerToken)).statusCode).toBe(403);
  });

  it("tracks what each person owes and moves the cash drawer", async () => {
    const add = (body: object) => call("POST", "/staff/entries", t.adminToken, { userId: t.engineerId, ...body });
    const adv = await add({ kind: "advance", amountPt: egp(500), fromCash: true, note: "سلفة" });
    expect(adv.statusCode).toBe(201);
    expect((await add({ kind: "debt", amountPt: egp(200) })).statusCode).toBe(201);
    expect((await add({ kind: "repayment", amountPt: egp(150), fromCash: true })).statusCode).toBe(201);
    expect((await add({ kind: "expense", amountPt: egp(40), fromCash: true, note: "مواصلات" })).statusCode).toBe(201);
    expect((await add({ kind: "debt", amountPt: egp(1), fromCash: true })).statusCode).toBe(422);

    const [cash] = await t.db.select().from(cashMovements).where(eq(cashMovements.refId, adv.json().id));
    expect(cash.amountPt).toBe(-egp(500));

    const s = (await call("GET", `/staff?month=${month}`, t.adminToken)).json();
    const me = s.people.find((p: { userId: string }) => p.userId === t.engineerId);
    expect(me).toMatchObject({ owedPt: egp(550), advancePt: egp(500), debtPt: egp(200), repaymentPt: egp(150), expensePt: egp(40) });
    expect(s.entries).toHaveLength(4);

    const profit = (await call("GET", `/reports/sales?from=${today}&to=${today}`, t.adminToken)).json();
    expect(profit.summary.expensesPt).toBe(egp(40));
    const exp = (await call("GET", `/reports/expenses?from=${today}&to=${today}`, t.adminToken)).json();
    expect(exp.rows).toContainEqual({ category: "مصروفات الموظفين", count: 1, amount: egp(40) });
  });

  it("stores who approved a movement and how it was paid; only cash from the drawer moves the drawer", async () => {
    const employeeId = (await call("POST", "/employees", t.adminToken, { name: "سعيد الكهربائي" })).json().id;
    const add = (body: object) => call("POST", "/staff/entries", t.adminToken, { employeeId, ...body });
    const drawer = async (id: string) => t.db.select().from(cashMovements).where(eq(cashMovements.refId, id));
    const saved = async (id: string) => (await t.db.select().from(staffEntries).where(eq(staffEntries.id, id)))[0];

    // An advance by instapay from outside the drawer: no drawer row, approver and method stored.
    const insta = await add({ kind: "advance", amountPt: egp(200), paymentMethodId: "instapay", fromCash: false, approvedById: t.engineerId });
    expect(insta.statusCode).toBe(201);
    expect(await drawer(insta.json().id)).toHaveLength(0);
    expect(await saved(insta.json().id)).toMatchObject({ approvedBy: t.engineerId, paymentMethodId: "instapay", fromCash: false });

    // The drawer is cash only; credit, unknown methods and a stopped approver are refused.
    expect((await add({ kind: "advance", amountPt: egp(1), paymentMethodId: "instapay", fromCash: true })).statusCode).toBe(422);
    expect((await add({ kind: "repayment", amountPt: egp(1), paymentMethodId: "vodafone_cash", fromCash: true })).statusCode).toBe(422);
    expect((await add({ kind: "advance", amountPt: egp(1), paymentMethodId: "credit" })).statusCode).toBe(422);
    expect((await add({ kind: "advance", amountPt: egp(1), paymentMethodId: "nope" })).statusCode).toBe(422);
    await call("PATCH", `/users/${t.engineerId}`, t.adminToken, { active: false });
    expect((await add({ kind: "advance", amountPt: egp(1), approvedById: t.engineerId })).statusCode).toBe(422);
    await call("PATCH", `/users/${t.engineerId}`, t.adminToken, { active: true });

    // The old body (no approver, no method): one drawer row as before, saved as cash approved by the actor.
    const old = await add({ kind: "advance", amountPt: egp(300), fromCash: true });
    expect(old.statusCode).toBe(201);
    expect((await drawer(old.json().id)).map((c) => c.amountPt)).toEqual([-egp(300)]);
    expect(await saved(old.json().id)).toMatchObject({ approvedBy: t.adminId, paymentMethodId: "cash", fromCash: true });
    // Cash from outside the drawer (the owner's pocket) moves nothing; debt and deduction never get a method.
    const pocket = await add({ kind: "expense", amountPt: egp(20), paymentMethodId: "cash", fromCash: false });
    expect(await drawer(pocket.json().id)).toHaveLength(0);
    const debt = await add({ kind: "debt", amountPt: egp(5), paymentMethodId: "instapay" });
    expect(await saved(debt.json().id)).toMatchObject({ paymentMethodId: null, approvedBy: t.adminId });

    const mine = (await call("GET", `/staff?month=${month}`, t.adminToken)).json().entries.filter((e: { employeeId: string }) => e.employeeId === employeeId);
    expect(mine.find((e: { id: string }) => e.id === insta.json().id)).toMatchObject({ approvedByName: "محمود سمير", paymentMethodId: "instapay", paymentMethodLabel: "إنستا باي", fromCash: false });
    expect(mine.find((e: { id: string }) => e.id === old.json().id)).toMatchObject({ approvedByName: "أحمد الطنطاوي", paymentMethodLabel: "كاش", fromCash: true });
    const ledger = (await call("GET", `/employees/${employeeId}`, t.adminToken)).json().ledger;
    expect(ledger.find((l: { id: string }) => l.id === insta.json().id)).toMatchObject({ approvedByName: "محمود سمير", paymentMethodLabel: "إنستا باي", fromCash: false });
    expect(ledger.find((l: { id: string }) => l.id === debt.json().id)).toMatchObject({ paymentMethodId: null, paymentMethodLabel: null });
  });

  it("never edits or deletes a recorded entry", async () => {
    await expect(t.db.update(staffEntries).set({ amountPt: 1 })).rejects.toThrow();
  });
});
