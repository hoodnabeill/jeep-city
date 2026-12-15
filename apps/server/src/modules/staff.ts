/**
 * Staff (الموظفين), staff.manage: every engineer and technician with what they owe the shop, and the month's
 * advances, debts, repayments, expenses spent on them and bonuses. Entries are append-only; a mistake is fixed
 * with an opposite entry (a repayment cancels an advance).
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { cairoDay, salaryLine, suggestedAdvance, uuidv7 } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import { employees, paymentMethods, salaryPayments, staffEntries, users } from "../db/schema";
import { AppError, notFound } from "../errors";
import { Id, int, ptIn } from "../http";
import { findEmployee, oneOf, owed } from "./employees";
import { once } from "./repeat";
import { insertCash } from "./cash";

/** A salary payment of month m that nobody cancelled (p is its alias). */
const PAID = (m: string) => sql`p.month = ${m} and p.reversal_of is null and not exists (select 1 from salary_payments r where r.reversal_of = p.id)`;

/** deduction (خصم/جزاء): lowers that month's salary only; no cash and no change to what the person owes. */
export const STAFF_KINDS = ["advance", "debt", "repayment", "expense", "deduction"] as const;
const KIND_LABEL: Record<(typeof STAFF_KINDS)[number], string> = { advance: "سلفة", debt: "مديونية", repayment: "سداد", expense: "مصروف", deduction: "خصم" };
/** Cash drawer: an advance or expense leaves it, a repayment comes back into it. */
const CASH: Partial<Record<(typeof STAFF_KINDS)[number], { sign: 1 | -1; kind: string }>> = {
  advance: { sign: -1, kind: "withdrawal" }, expense: { sign: -1, kind: "expense" }, repayment: { sign: 1, kind: "deposit" },
};
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "الشهر بالشكل 2026-11.");
// 2026/12, not 2026-12: after Arabic text the bidi algorithm flips a hyphenated month into 12-2026.
const slash = (m: string) => m.replace("-", "/");
const egpText = (pt: number) => `${(pt / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })} ج`;
const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

type Row = Record<string, unknown>;
const rows = async (db: Db, q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { rows: Row[] }).rows;

const monthDay = (col: string, m: string) => sql.raw(`(${col} at time zone 'Africa/Cairo')::date between '${m}-01'::date and '${lastDay(m)}'::date`);

/**
 * The salary sheet of one month (Cairo): a row per live employee with a base salary, or any bonus, deduction, advance or payment that month.
 * Unpaid rows are live and suggest the advance deduction; a paid row shows what was saved on the payment.
 */
export async function payrollSheet(db: Db, month: string) {
  const live = await rows(db, sql`
    select * from (
      select e.id as "employeeId", e.name, coalesce(e.job, '') as job, e.base_salary_pt as "liveBasePt",
        (select coalesce(sum(b.amount_pt), 0) from bonuses b where b.employee_id = e.id and ${monthDay("b.given_at", month)}) as "bonusPt",
        (select coalesce(sum(s.amount_pt), 0) from staff_entries s where s.employee_id = e.id and s.kind = 'deduction' and ${monthDay("s.at", month)}) as "deductionPt",
        (select coalesce(sum(s.amount_pt), 0) from staff_entries s where s.employee_id = e.id and s.kind = 'advance' and ${monthDay("s.at", month)}) as "monthAdvancePt",
        (select coalesce(sum(${owed("s")}), 0) from staff_entries s where s.employee_id = e.id) as "owedPt",
        exists (select 1 from salary_payments x where x.employee_id = e.id and x.month = ${month}) as "hasPayment",
        p.id as "paymentId", p.paid_at as "paidAt", p.base_pt as "paidBasePt", p.bonus_pt as "paidBonusPt", p.deduction_pt as "paidDeductionPt",
        p.advance_pt as "paidAdvancePt", p.debt_pt as "paidDebtPt", p.net_pt as "paidNetPt"
      from employees e left join salary_payments p on p.employee_id = e.id and ${PAID(month)}
      where (e.archived_at is null and e.active) or p.id is not null -- a paid month keeps its row even after the file is turned off
    ) x where x."liveBasePt" > 0 or x."bonusPt" > 0 or x."deductionPt" > 0 or x."monthAdvancePt" > 0 or x."hasPayment"
    order by x.name`);
  return live.map((r) => {
    const n = (k: string) => Number(r[k]);
    const paid = r.paymentId != null;
    const advancePt = paid ? n("paidAdvancePt") : suggestedAdvance(n("monthAdvancePt"), n("owedPt"));
    const row = {
      employeeId: r.employeeId, name: r.name, job: r.job,
      basePt: paid ? n("paidBasePt") : n("liveBasePt"), bonusPt: paid ? n("paidBonusPt") : n("bonusPt"), deductionPt: paid ? n("paidDeductionPt") : n("deductionPt"),
      monthAdvancePt: n("monthAdvancePt"), owedPt: n("owedPt"), advancePt, debtPt: paid ? n("paidDebtPt") : 0,
      paymentId: r.paymentId ?? null, paidAt: r.paidAt ?? null,
      changedAfterPay: paid && (n("bonusPt") !== n("paidBonusPt") || n("deductionPt") !== n("paidDeductionPt")),
    };
    // An unpaid net can be negative until the owner lowers the deductions; the pay dialog shows that error.
    return { ...row, netPt: paid ? n("paidNetPt") : row.basePt + row.bonusPt - row.deductionPt - advancePt - row.debtPt };
  });
}

export function staffRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const manage = [auth, requirePerm("staff.manage")];

  app.get("/staff", { preHandler: manage }, async (req) => {
    const { month } = z.object({ month: Month }).parse(req.query);
    const from = `${month}-01`, to = lastDay(month);
    const inMonth = (col: string) => sql.raw(`(${col} at time zone 'Africa/Cairo')::date between '${from}'::date and '${to}'::date`);
    const people = await rows(db, sql`
      select p.id as "employeeId", p.user_id as "userId", p.technician_id as "technicianId", p.name, coalesce(p.job, '') as role, p.active,
        coalesce(sum(${owed("e")}), 0) as "owedPt",
        coalesce(sum(e.amount_pt) filter (where e.kind = 'advance' and ${inMonth("e.at")}), 0) as "advancePt",
        coalesce(sum(e.amount_pt) filter (where e.kind = 'debt' and ${inMonth("e.at")}), 0) as "debtPt",
        coalesce(sum(e.amount_pt) filter (where e.kind = 'repayment' and ${inMonth("e.at")}), 0) as "repaymentPt",
        coalesce(sum(e.amount_pt) filter (where e.kind = 'expense' and ${inMonth("e.at")}), 0) as "expensePt",
        coalesce(sum(e.amount_pt) filter (where e.kind = 'deduction' and ${inMonth("e.at")}), 0) as "deductionPt",
        (select coalesce(sum(b.amount_pt), 0) from bonuses b where b.employee_id = p.id and ${inMonth("b.given_at")}) as "bonusPt"
      from employees p left join staff_entries e on e.employee_id = p.id
      where p.archived_at is null
      group by p.id
      order by p.active desc, role, p.name`);
    const entries = await rows(db, sql`
      select e.id, e.kind, p.name as person, e.employee_id as "employeeId", e.amount_pt as "amountPt", e.at, e.from_cash as "fromCash", e.note,
          u.display_name as "approvedByName", e.payment_method_id as "paymentMethodId", m.label as "paymentMethodLabel"
        from staff_entries e left join employees p on p.id = e.employee_id
          left join users u on u.id = e.approved_by left join payment_methods m on m.id = e.payment_method_id
        where ${inMonth("e.at")}
      union all
      select b.id, 'bonus', p.name, b.employee_id, b.amount_pt, b.given_at, false, b.reason, null, null, null
        from bonuses b left join employees p on p.id = b.employee_id where ${inMonth("b.given_at")}
      order by at desc`);
    const num = ["owedPt", "advancePt", "debtPt", "repaymentPt", "expensePt", "deductionPt", "bonusPt", "amountPt"];
    const typed = (r: Row) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, num.includes(k) ? Number(v) : v]));
    return { month, people: people.map(typed), entries: entries.map(typed) };
  });

  app.post("/staff/entries", { preHandler: manage }, async (req, reply) => {
    const e = z.object({
      id: z.uuid().optional(), employeeId: z.uuid().optional(), userId: z.uuid().optional(), technicianId: z.uuid().optional(), kind: z.enum(STAFF_KINDS),
      amountPt: ptIn.positive(), at: z.iso.date().optional(), fromCash: z.boolean().default(false), note: z.string().trim().max(300).optional(),
      /** Who approved it (default: whoever records it) and how it was paid (money kinds only, default cash). */
      approvedById: z.uuid().optional(), paymentMethodId: z.string().min(1).max(40).optional(),
    }).refine(oneOf, "اختار موظف واحد.").parse(req.body);
    const actor = actorOf(req);
    const id = e.id ?? uuidv7();
    const r = await once(db, actor, staffEntries, e.id, async (tx) => {
      // The file fills all three columns, so the people report and old queries keep working.
      const person = await findEmployee(tx, e);
      const cash = e.fromCash ? CASH[e.kind] : undefined;
      if (e.fromCash && !cash) throw new AppError(422, "no_cash", e.kind === "deduction" ? "الخصم مش بيطلع من الخزنة. سجّله من غير الخزنة." : "المديونية مش بتطلع من الخزنة. سجّلها من غير الخزنة.");
      // Only a sent approver or method is checked: an old or queued body (none of them) saves exactly as before, as cash by the actor.
      if (e.approvedById && e.approvedById !== actor.id) {
        const [u] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, e.approvedById), eq(users.active, true), isNull(users.archivedAt)));
        if (!u) throw new AppError(422, "bad_approver", "اللي وافق لازم يكون مستخدم شغّال.");
      }
      const money = !!CASH[e.kind]; // debt and deduction move no money: no method
      let method: string | null = money ? "cash" : null;
      if (money && e.paymentMethodId) {
        const [m] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, e.paymentMethodId));
        if (!m || !m.active || m.isCredit) throw new AppError(422, "bad_method", "طريقة الدفع دي مش متاحة.");
        if (cash && !m.isCash) throw new AppError(422, "not_cash", `${m.label} مش بيعدّي على خزنة المحل. اختار «من برا الخزنة» أو كاش.`);
        method = m.id;
      }
      const at = e.at ? new Date(`${e.at}T12:00:00+02:00`) : new Date();
      await tx.insert(staffEntries).values({ id, employeeId: person.id, userId: person.userId, technicianId: person.technicianId, kind: e.kind, amountPt: e.amountPt, at, fromCash: !!cash, note: e.note ?? null, approvedBy: e.approvedById ?? actor.id, paymentMethodId: method, createdBy: actor.id });
      // The cash moves now, even when the entry is dated back (at stays for the month), like salaries.
      if (cash) await insertCash(tx, { id: uuidv7(), amountPt: cash.sign * e.amountPt, kind: cash.kind, refType: "staff_entry", refId: id, note: `${KIND_LABEL[e.kind]}: ${person.name}`, createdBy: actor.id });
      await audit(tx, actor, `staff.${e.kind}`, "staff_entry", id, null, e);
      return { id };
    }, (row) => ({ id: row.id }));
    reply.status(r.repeat ? 200 : 201);
    return r.body;
  });

  /** Pay one employee's month: everything but the two deductions is recomputed here from the DB. */
  app.post("/staff/salaries", { preHandler: manage }, async (req, reply) => {
    const b = z.object({
      id: z.uuid().optional(), employeeId: z.uuid(), month: Month, advancePt: ptIn.nonnegative().default(0), debtPt: ptIn.nonnegative().default(0),
      paidAt: z.iso.date().optional(), fromCash: z.boolean().default(true), note: z.string().trim().max(300).optional(),
      /** The net the screen showed: a stale sheet (or an offline payment) is refused when the live net differs. */
      netPt: int.optional(),
    }).parse(req.body);
    const actor = actorOf(req);
    const id = b.id ?? uuidv7();
    const r = await once(db, actor, salaryPayments, b.id, async (tx) => {
      const today = cairoDay();
      if (b.month > today.slice(0, 7)) throw new AppError(422, "future_month", "الشهر ده لسه مجاش.");
      // A future date would count the salary in a later month's profit.
      if (b.paidAt && b.paidAt > today) throw new AppError(422, "future_date", "تاريخ القبض لسه مجاش.");
      const [f] = await tx.select().from(employees).where(and(eq(employees.id, b.employeeId), isNull(employees.archivedAt))).for("update");
      if (!f) throw notFound("الموظف");
      // The sheet hides a stopped file, so a payment to it could not be seen or cancelled there.
      if (!f.active) throw new AppError(422, "employee_off", "الموظف ده موقوف. شغّله من ملفه الأول.");
      const [done] = await rows(tx, sql`select 1 from salary_payments p where p.employee_id = ${f.id} and ${PAID(b.month)}`);
      if (done) throw new AppError(409, "salary_paid", "مرتب الشهر ده اتقبض قبل كده. ألغيه الأول لو فيه غلط.");
      const [live] = await rows(tx, sql`select
          (select coalesce(sum(x.amount_pt), 0) from bonuses x where x.employee_id = ${f.id} and ${monthDay("x.given_at", b.month)}) as bonus,
          (select coalesce(sum(x.amount_pt), 0) from staff_entries x where x.employee_id = ${f.id} and x.kind = 'deduction' and ${monthDay("x.at", b.month)}) as deduction,
          (select coalesce(sum(${owed("x")}), 0) from staff_entries x where x.employee_id = ${f.id}) as owed`);
      const bonusPt = Number(live.bonus), deductionPt = Number(live.deduction);
      const line = salaryLine({ basePt: f.baseSalaryPt, bonusPt, deductionPt, advancePt: b.advancePt, debtPt: b.debtPt, owedPt: Number(live.owed) });
      if (line.error) throw new AppError(422, "bad_salary", line.error);
      if (b.netPt !== undefined && b.netPt !== line.netPt) throw new AppError(409, "net_changed", `الصافي اتغير: كان ${egpText(b.netPt)} وبقى ${egpText(line.netPt)}. افتح الشيت تاني.`, { sentPt: b.netPt, netPt: line.netPt });
      const at = b.paidAt ? new Date(`${b.paidAt}T12:00:00+02:00`) : new Date();
      const cash = b.fromCash && line.netPt > 0;
      await tx.insert(salaryPayments).values({ id, employeeId: f.id, month: b.month, basePt: f.baseSalaryPt, bonusPt, deductionPt, advancePt: b.advancePt, debtPt: b.debtPt, netPt: line.netPt, paidAt: at, fromCash: cash, note: b.note ?? null, createdBy: actor.id });
      const taken = b.advancePt + b.debtPt;
      if (taken > 0) await tx.insert(staffEntries).values({ id: uuidv7(), employeeId: f.id, userId: f.userId, technicianId: f.technicianId, kind: "repayment", amountPt: taken, at, fromCash: false, note: `خصم من مرتب ${slash(b.month)}`, salaryId: id, createdBy: actor.id });
      // The cash leaves the drawer now, even when the salary is dated back: the open drawer counts it (paidAt stays for profit).
      if (cash) await insertCash(tx, { id: uuidv7(), amountPt: -line.netPt, kind: "salary", refType: "salary_payment", refId: id, note: `مرتب ${slash(b.month)}: ${f.name}`, createdBy: actor.id });
      await audit(tx, actor, "staff.salary", "salary_payment", id, null, { ...b, basePt: f.baseSalaryPt, bonusPt, deductionPt, netPt: line.netPt });
      return { id, netPt: line.netPt };
    }, (row) => ({ id: row.id, netPt: row.netPt }));
    reply.status(r.repeat ? 200 : 201);
    return r.body;
  });

  /** Cancel a payment: a negated row, the cash back, and a debt entry that gives back what the salary took off. One cancel per payment. */
  app.post("/staff/salaries/:id/reverse", { preHandler: manage }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const { note } = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    const actor = actorOf(req);
    const rid = uuidv7();
    const done = () => new AppError(409, "salary_reversed", "القبض ده اتلغى قبل كده.");
    await db.transaction(async (tx) => {
      const [p] = await tx.select().from(salaryPayments).where(eq(salaryPayments.id, id));
      if (!p) throw notFound("المرتب");
      if (p.reversalOf) throw new AppError(422, "is_reversal", "ده إلغاء قبض. مينفعش يتلغي.");
      const [f] = await tx.select().from(employees).where(eq(employees.id, p.employeeId)).for("update");
      const [again] = await tx.select({ id: salaryPayments.id }).from(salaryPayments).where(eq(salaryPayments.reversalOf, id));
      if (again) throw done();
      const at = new Date();
      await tx.insert(salaryPayments).values({ id: rid, employeeId: p.employeeId, month: p.month, basePt: -p.basePt, bonusPt: -p.bonusPt, deductionPt: -p.deductionPt, advancePt: -p.advancePt, debtPt: -p.debtPt, netPt: -p.netPt, paidAt: at, fromCash: p.fromCash, note: note ?? null, reversalOf: id, createdBy: actor.id });
      const taken = p.advancePt + p.debtPt;
      if (taken > 0) await tx.insert(staffEntries).values({ id: uuidv7(), employeeId: f.id, userId: f.userId, technicianId: f.technicianId, kind: "debt", amountPt: taken, at, fromCash: false, note: `إلغاء خصم مرتب ${slash(p.month)}`, salaryId: rid, createdBy: actor.id });
      if (p.fromCash) await insertCash(tx, { id: uuidv7(), amountPt: p.netPt, kind: "salary", refType: "salary_payment", refId: rid, note: `إلغاء مرتب ${slash(p.month)}: ${f.name}`, createdBy: actor.id });
      await audit(tx, actor, "staff.salary.reverse", "salary_payment", rid, { id, netPt: p.netPt }, { reversalOf: id, month: p.month, note });
    }).catch((e) => { throw ((e as { cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code) === "23505" ? done() : e; });
    reply.status(201);
    return { id: rid };
  });
}
