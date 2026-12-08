/** Employee files (Phase D): one file per user and technician by trigger, links are unique, the off switch follows the technician, deductions don't touch «عليه». */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { egp, uuidv7 } from "@jc/core";
import { auditLog, bonuses, employees, salaryPayments, staffEntries, technicians, users } from "../src/db/schema";
import { linkTaken } from "../src/modules/employees";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t.close(); });
const call = (method: "GET" | "POST" | "PATCH", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const month = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }).slice(0, 7);
const fileOf = async (id: string) => (await call("GET", `/employees/${id}`, t.adminToken)).json();

describe("employee files", () => {
  it("keeps engineers out", async () => {
    const [mine] = await t.db.select().from(employees).where(eq(employees.userId, t.engineerId));
    expect((await call("GET", "/employees", t.engineerToken)).statusCode).toBe(403);
    expect((await call("POST", "/employees", t.engineerToken, { name: "عم سيد" })).statusCode).toBe(403);
    expect((await call("GET", `/employees/${mine.id}`, t.engineerToken)).statusCode).toBe(403);
    expect((await call("PATCH", `/employees/${mine.id}`, t.engineerToken, { baseSalaryPt: 1 })).statusCode).toBe(403);
    expect((await call("POST", "/staff/salaries", t.engineerToken, { employeeId: mine.id, month })).statusCode).toBe(403);
    expect((await call("GET", `/reports/payroll?from=${month}-01&to=${month}-28`, t.engineerToken)).statusCode).toBe(403);
  });

  it("gives every user and new technician one file, by trigger", async () => {
    const admin = await t.db.select().from(employees).where(eq(employees.userId, t.adminId));
    const eng = await t.db.select().from(employees).where(eq(employees.userId, t.engineerId));
    expect(admin).toHaveLength(1);
    expect(admin[0]).toMatchObject({ name: "أحمد الطنطاوي", job: "إدارة", baseSalaryPt: 0, active: true });
    expect(eng[0]).toMatchObject({ name: "محمود سمير", job: "مهندس" });

    const tech = await call("POST", "/technicians", t.adminToken, { name: "حسن الكهربائي", phone: "01001112223" });
    expect(tech.statusCode).toBe(201);
    const files = await t.db.select().from(employees).where(eq(employees.technicianId, tech.json().id));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ name: "حسن الكهربائي", job: "فني", phone: "01001112223" });
  });

  it("adds a file as a technician with no duplicate, refuses a used link, and mirrors the off switch", async () => {
    const techsBefore = (await t.db.select().from(technicians)).length;
    const filesBefore = (await t.db.select().from(employees)).length;
    const r = await call("POST", "/employees", t.adminToken, { name: "رضا السمكري", job: "سمكري", phone: "01112223334", hireDate: "2026-01-10", baseSalaryPt: egp(7000), asTechnician: true });
    expect(r.statusCode).toBe(201);
    expect((await t.db.select().from(technicians)).length).toBe(techsBefore + 1);
    expect((await t.db.select().from(employees)).length).toBe(filesBefore + 1);
    const f = await fileOf(r.json().id);
    expect(f).toMatchObject({ name: "رضا السمكري", job: "سمكري", hireDate: "2026-01-10", baseSalaryPt: egp(7000), technicianName: "رضا السمكري", technicianActive: true, owedPt: 0 });

    const dup = await call("POST", "/employees", t.adminToken, { name: "نسخة تانية", userId: t.engineerId });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.message).toBe("الحساب ده مربوط بموظف تاني.");
    expect((await call("PATCH", `/employees/${r.json().id}`, t.adminToken, { userId: t.adminId })).statusCode).toBe(409);
    expect((await call("POST", "/employees", t.adminToken, { name: "حساب مش موجود", userId: uuidv7() })).statusCode).toBe(404);
    // Two requests racing past the check hit the unique index; that error maps to the same 409.
    const race = await t.db.insert(employees).values({ id: uuidv7(), name: "نسخة", userId: t.adminId }).catch((e: unknown) => e);
    expect(linkTaken(race)).toBe(true);
    // The edit form resends the current link; an archived account is still accepted as long as it doesn't change.
    const gone = uuidv7();
    await t.db.insert(users).values({ id: gone, username: "gone", displayName: "مهندس قديم", role: "engineer", passwordHash: "x", archivedAt: new Date() });
    const [old] = await t.db.select().from(employees).where(eq(employees.userId, gone));
    expect((await call("PATCH", `/employees/${old.id}`, t.adminToken, { userId: gone, archived: false })).statusCode).toBe(200);
    expect((await call("POST", "/employees", t.adminToken, { name: "ربط بحساب مؤرشف", userId: gone })).statusCode).toBe(404);

    expect((await call("PATCH", `/employees/${r.json().id}`, t.adminToken, { active: false })).statusCode).toBe(200);
    const [off] = await t.db.select().from(technicians).where(eq(technicians.id, f.technicianId));
    expect(off.active).toBe(false);
    await call("PATCH", `/employees/${r.json().id}`, t.adminToken, { active: true });
    const [on] = await t.db.select().from(technicians).where(eq(technicians.id, f.technicianId));
    expect(on.active).toBe(true);
    // The technician switch in settings moves the file too.
    await call("PATCH", `/technicians/${f.technicianId}`, t.adminToken, { active: false });
    expect((await fileOf(r.json().id)).active).toBe(false);
    await call("PATCH", `/technicians/${f.technicianId}`, t.adminToken, { active: true });
    expect((await fileOf(r.json().id)).active).toBe(true);

    // An unlinked file switched on as a technician keeps its own id: the technician's trigger-made file is dropped.
    const plain = (await call("POST", "/employees", t.adminToken, { name: "مصطفى الدهان" })).json().id;
    expect((await call("PATCH", `/employees/${plain}`, t.adminToken, { asTechnician: true })).statusCode).toBe(200);
    const linked = await fileOf(plain);
    expect(linked.technicianName).toBe("مصطفى الدهان");
    expect(await t.db.select().from(employees).where(eq(employees.technicianId, linked.technicianId))).toHaveLength(1);

    // Archived files leave the list unless all=1.
    await call("PATCH", `/employees/${r.json().id}`, t.adminToken, { archived: true });
    expect((await call("GET", "/employees", t.adminToken)).json().map((e: { id: string }) => e.id)).not.toContain(r.json().id);
    expect((await call("GET", "/employees?all=1", t.adminToken)).json().map((e: { id: string }) => e.id)).toContain(r.json().id);
  });

  it("switches «بيشتغل على العربيات» off and on: the technician goes off the pickers and back, the link stays", async () => {
    const id = (await call("POST", "/employees", t.adminToken, { name: "كمال العفشجي", job: "فني", asTechnician: true })).json().id;
    const techId = (await fileOf(id)).technicianId;
    const tech = async () => (await t.db.select().from(technicians).where(eq(technicians.id, techId)))[0];
    expect((await tech()).active).toBe(true);
    // The edit form resends active with the switch: off wins.
    expect((await call("PATCH", `/employees/${id}`, t.adminToken, { active: true, asTechnician: false })).statusCode).toBe(200);
    expect(await fileOf(id)).toMatchObject({ technicianId: techId, technicianActive: false, active: true });
    // A later edit resends active with no switch (unchanged): off stays off.
    expect((await call("PATCH", `/employees/${id}`, t.adminToken, { active: true, archived: false, phone: "0100" })).statusCode).toBe(200);
    expect(await fileOf(id)).toMatchObject({ technicianActive: false, phone: "0100" });
    expect((await tech()).active).toBe(false);
    expect((await call("PATCH", `/employees/${id}`, t.adminToken, { asTechnician: true })).statusCode).toBe(200);
    expect(await fileOf(id)).toMatchObject({ technicianId: techId, technicianActive: true });
    expect(await t.db.select().from(employees).where(eq(employees.technicianId, techId))).toHaveLength(1);
    // A stopped file keeps its technician off even with the switch on.
    await call("PATCH", `/employees/${id}`, t.adminToken, { active: false, asTechnician: true });
    expect((await tech()).active).toBe(false);
    await call("PATCH", `/employees/${id}`, t.adminToken, { active: true });
    expect((await tech()).active).toBe(true);
  });

  it("audits a base-salary change with before and after", async () => {
    const [mine] = await t.db.select().from(employees).where(eq(employees.userId, t.engineerId));
    expect((await call("PATCH", `/employees/${mine.id}`, t.adminToken, { baseSalaryPt: egp(9000) })).statusCode).toBe(200);
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, "employee.update"), eq(auditLog.entityId, mine.id)));
    expect(a.before).toMatchObject({ baseSalaryPt: 0 });
    expect(a.after).toMatchObject({ name: mine.name, job: mine.job, userId: t.engineerId, baseSalaryPt: egp(9000) });
    expect(Object.keys(a.after as object).sort()).toEqual(Object.keys(a.before as object).sort());
  });

  it("lets a file with no links get an advance, a deduction and a bonus; a deduction leaves «عليه» alone", async () => {
    const r = await call("POST", "/employees", t.adminToken, { name: "عم سيد", job: "عامل", baseSalaryPt: egp(4000) });
    expect(r.statusCode).toBe(201);
    const employeeId = r.json().id;
    const entry = (body: object) => call("POST", "/staff/entries", t.adminToken, { employeeId, ...body });
    expect((await entry({ kind: "advance", amountPt: egp(300), fromCash: true })).statusCode).toBe(201);
    expect((await fileOf(employeeId)).owedPt).toBe(egp(300));
    expect((await entry({ kind: "deduction", amountPt: egp(100), note: "تأخير" })).statusCode).toBe(201);
    expect((await entry({ kind: "deduction", amountPt: egp(100), fromCash: true })).statusCode).toBe(422);
    expect((await call("POST", "/bonuses", t.adminToken, { employeeId, amountPt: egp(50), reason: "شغل جمعة" })).statusCode).toBe(201);
    expect((await call("POST", "/staff/entries", t.adminToken, { employeeId, userId: t.engineerId, kind: "debt", amountPt: 1 })).statusCode).toBe(422);

    const f = await fileOf(employeeId);
    expect(f.owedPt).toBe(egp(300));
    expect(f.ledger).toHaveLength(1);
    expect(f.ledger[0]).toMatchObject({ kind: "advance", amountPt: egp(300), balancePt: egp(300) });

    const s = (await call("GET", `/staff?month=${month}`, t.adminToken)).json();
    expect(s.people.find((p: { employeeId: string }) => p.employeeId === employeeId))
      .toMatchObject({ userId: null, technicianId: null, name: "عم سيد", role: "عامل", owedPt: egp(300), advancePt: egp(300), deductionPt: egp(100), bonusPt: egp(50) });
    expect(s.entries.filter((e: { employeeId: string }) => e.employeeId === employeeId)).toHaveLength(3);
  });

  it("fills employee_id on entries and bonuses posted the old way", async () => {
    const [mine] = await t.db.select().from(employees).where(eq(employees.userId, t.engineerId));
    const e = await call("POST", "/staff/entries", t.adminToken, { userId: t.engineerId, kind: "debt", amountPt: egp(10) });
    const b = await call("POST", "/bonuses", t.adminToken, { userId: t.engineerId, amountPt: egp(5), reason: "حافز" });
    const [se] = await t.db.select().from(staffEntries).where(eq(staffEntries.id, e.json().id));
    const [bo] = await t.db.select().from(bonuses).where(eq(bonuses.id, b.json().id));
    expect(se).toMatchObject({ employeeId: mine.id, userId: t.engineerId, technicianId: null });
    expect(bo).toMatchObject({ employeeId: mine.id, userId: t.engineerId });
  });

  it("never edits or deletes a bonus or a salary payment", async () => {
    const [mine] = await t.db.select().from(employees).where(eq(employees.userId, t.engineerId));
    await t.db.insert(salaryPayments).values({ id: uuidv7(), employeeId: mine.id, month, basePt: 0, bonusPt: 0, deductionPt: 0, advancePt: 0, debtPt: 0, netPt: 0, paidAt: new Date(), fromCash: false });
    await expect(t.db.update(bonuses).set({ amountPt: 1 })).rejects.toThrow();
    await expect(t.db.delete(bonuses)).rejects.toThrow();
    await expect(t.db.update(salaryPayments).set({ netPt: 1 })).rejects.toThrow();
    await expect(t.db.delete(salaryPayments)).rejects.toThrow();
  });

  it("follows a user's off switch and takes an unlinked technician off the pickers", async () => {
    const person = async () => (await call("GET", `/staff?month=${month}`, t.adminToken)).json().people.find((p: { userId: string }) => p.userId === t.engineerId);
    expect((await call("PATCH", `/users/${t.engineerId}`, t.adminToken, { active: false })).statusCode).toBe(200);
    expect(await person()).toMatchObject({ active: false });
    await call("PATCH", `/users/${t.engineerId}`, t.adminToken, { active: true });
    expect(await person()).toMatchObject({ active: true });

    const r = (await call("POST", "/employees", t.adminToken, { name: "وليد الميكانيكي", asTechnician: true })).json().id;
    const techId = (await fileOf(r)).technicianId;
    expect((await call("PATCH", `/employees/${r}`, t.adminToken, { technicianId: null })).statusCode).toBe(200);
    const [old] = await t.db.select().from(technicians).where(eq(technicians.id, techId));
    expect(old.active).toBe(false);
  });
});
