/**
 * Employee files (ملفات الموظفين), staff.manage: one file per person who works at the shop, optionally linked to a
 * technician and/or a user account. A DB trigger makes the file of every new user and technician (0012). Each file
 * has a debt ledger (advance, debt, repayment) with a running balance, and its salary payments.
 */
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { uuidv7 } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import { employees, technicians, users } from "../db/schema";
import { AppError, notFound } from "../errors";
import { Id, int, opt, ptIn } from "../http";

/** What one staff entry adds to «عليه». Each kind is named: expense and deduction are 0. */
export const owed = (a: string) => sql.raw(`case ${a}.kind when 'advance' then ${a}.amount_pt when 'debt' then ${a}.amount_pt when 'repayment' then -${a}.amount_pt else 0 end`);

/** Exactly one of employeeId, userId, technicianId (staff entries and bonuses). */
export const oneOf = (x: { employeeId?: string; userId?: string; technicianId?: string }) => [x.employeeId, x.userId, x.technicianId].filter(Boolean).length === 1;

/** The live (non-archived) file for an employee id, or for a linked user or technician. */
export async function findEmployee(db: Db, who: { employeeId?: string; userId?: string; technicianId?: string }) {
  const where = who.employeeId ? eq(employees.id, who.employeeId) : who.userId ? eq(employees.userId, who.userId) : eq(employees.technicianId, who.technicianId!);
  const [f] = await db.select({ id: employees.id, name: employees.name, userId: employees.userId, technicianId: employees.technicianId })
    .from(employees).where(and(where, isNull(employees.archivedAt)));
  if (!f) throw notFound("الموظف");
  return f;
}

/** True for the unique-index error of a user or technician linked twice (two requests racing past linkFree). */
export const linkTaken = (e: unknown) => {
  const c = ((e as { cause?: unknown })?.cause ?? e) as { code?: string; constraint?: string; message?: string };
  return c?.code === "23505" && /employees_(user|technician)_uq/.test(c.constraint ?? c.message ?? "");
};
const LINK_USED = () => new AppError(409, "link_used", "الحساب ده مربوط بموظف تاني.");

type Row = Record<string, unknown>;
const rows = async (db: Db, q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { rows: Row[] }).rows;
const NUM = ["baseSalaryPt", "owedPt", "amountPt", "balancePt", "basePt", "bonusPt", "deductionPt", "advancePt", "debtPt", "netPt"];
const typed = (r: Row) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, NUM.includes(k) && v != null ? Number(v) : v]));

const FILE = sql`
  select e.id, e.name, e.job, e.phone, e.hire_date as "hireDate", e.base_salary_pt as "baseSalaryPt", e.notes, e.active, e.archived_at as "archivedAt",
    e.user_id as "userId", u.username, u.display_name as "userName", e.technician_id as "technicianId", t.name as "technicianName", t.active as "technicianActive",
    (select coalesce(sum(${owed("s")}), 0) from staff_entries s where s.employee_id = e.id) as "owedPt"
  from employees e left join users u on u.id = e.user_id left join technicians t on t.id = e.technician_id`;

const Fields = z.object({
  name: z.string().trim().min(2).max(80), job: opt(40), phone: opt(30), hireDate: z.iso.date().nullable().optional(),
  baseSalaryPt: ptIn.nonnegative(), notes: opt(500), userId: z.uuid().nullable().optional(), technicianId: z.uuid().nullable().optional(),
  /**
   * Works on cars (shows on the work-order pickers): true makes and links a technician when the file has none, or switches
   * the linked one back on; false switches it off and keeps the link, so old work orders keep his name.
   */
  asTechnician: z.boolean().optional(),
});

export function employeeRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const manage = [auth, requirePerm("staff.manage")];

  /** One link per file, to a live account: a user or technician already linked to another file is refused. */
  const linkFree = async (tx: Db, self: string | null, col: "userId" | "technicianId", link?: string | null) => {
    if (!link) return;
    const [found] = col === "userId"
      ? await tx.select({ id: users.id }).from(users).where(and(eq(users.id, link), isNull(users.archivedAt)))
      : await tx.select({ id: technicians.id }).from(technicians).where(and(eq(technicians.id, link), isNull(technicians.archivedAt)));
    if (!found) throw notFound(col === "userId" ? "الحساب" : "الفني");
    const [used] = await tx.select({ id: employees.id }).from(employees).where(and(eq(employees[col], link), self ? ne(employees.id, self) : undefined));
    if (used) throw LINK_USED();
  };
  /** A new technician for a file. Its insert trigger also makes a file for it, which the caller reuses or drops. */
  const newTechnician = async (tx: Db, name: string, phone: string | null, by: string) => {
    const id = uuidv7();
    await tx.insert(technicians).values({ id, name, phone, createdBy: by });
    return id;
  };

  app.get("/employees", { preHandler: manage }, async (req) => {
    const { all } = z.object({ all: z.enum(["0", "1"]).optional() }).parse(req.query);
    return (await rows(db, sql`${FILE} ${all === "1" ? sql`` : sql`where e.archived_at is null`} order by e.archived_at nulls first, e.active desc, e.name`)).map(typed);
  });

  app.get("/employees/:id", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const [file] = await rows(db, sql`${FILE} where e.id = ${id}`);
    if (!file) throw notFound("الموظف");
    const ledger = await rows(db, sql`
      select s.id, s.kind, s.amount_pt as "amountPt", s.at, s.from_cash as "fromCash", s.note, s.salary_id as "salaryId",
        u.display_name as "approvedByName", s.payment_method_id as "paymentMethodId", m.label as "paymentMethodLabel",
        sum(${owed("s")}) over (order by s.at, s.id) as "balancePt"
      from staff_entries s left join users u on u.id = s.approved_by left join payment_methods m on m.id = s.payment_method_id where s.employee_id = ${id} and s.kind in ('advance', 'debt', 'repayment') order by s.at, s.id`);
    const salaries = await rows(db, sql`
      select p.id, p.month, p.base_pt as "basePt", p.bonus_pt as "bonusPt", p.deduction_pt as "deductionPt", p.advance_pt as "advancePt",
        p.debt_pt as "debtPt", p.net_pt as "netPt", p.paid_at as "paidAt", p.from_cash as "fromCash", p.note, p.reversal_of as "reversalOf",
        exists (select 1 from salary_payments r where r.reversal_of = p.id) as reversed
      from salary_payments p where p.employee_id = ${id} order by p.month desc, p.paid_at desc`);
    return { ...typed(file), ledger: ledger.map(typed), salaries: salaries.map(typed) };
  });

  app.post("/employees", { preHandler: manage }, async (req, reply) => {
    const b = Fields.extend({ baseSalaryPt: ptIn.nonnegative().default(0) }).parse(req.body);
    const actor = actorOf(req);
    const id = await db.transaction(async (tx) => {
      const values = { name: b.name, job: b.job ?? null, phone: b.phone ?? null, hireDate: b.hireDate ?? null, baseSalaryPt: b.baseSalaryPt, notes: b.notes ?? null, userId: b.userId ?? null };
      await linkFree(tx, null, "userId", b.userId);
      await linkFree(tx, null, "technicianId", b.technicianId);
      let id = uuidv7();
      if (b.asTechnician && !b.technicianId) {
        // The technician's trigger makes its file; that file becomes this one, so there is no duplicate.
        const techId = await newTechnician(tx, b.name, b.phone ?? null, actor.id);
        [{ id }] = await tx.update(employees).set({ ...values, updatedAt: new Date() }).where(eq(employees.technicianId, techId)).returning({ id: employees.id });
      } else {
        await tx.insert(employees).values({ id, ...values, technicianId: b.technicianId ?? null, createdBy: actor.id });
      }
      await audit(tx, actor, "employee.create", "employee", id, null, b);
      return id;
    }).catch((e) => { throw linkTaken(e) ? LINK_USED() : e; });
    reply.status(201);
    return { id };
  });

  app.patch("/employees/:id", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const p = Fields.partial().extend({ active: z.boolean().optional(), archived: z.boolean().optional() }).parse(req.body);
    const actor = actorOf(req);
    await db.transaction(async (tx) => {
      const [f] = await tx.select().from(employees).where(eq(employees.id, id)).for("update");
      if (!f) throw notFound("الموظف");
      // Only a changed link is checked: the edit form resends the current one, even when its account is archived.
      if (p.userId !== f.userId) await linkFree(tx, id, "userId", p.userId);
      if (p.technicianId !== f.technicianId) await linkFree(tx, id, "technicianId", p.technicianId);
      let technicianId = p.technicianId === undefined ? f.technicianId : p.technicianId;
      if (p.asTechnician && !technicianId) {
        technicianId = await newTechnician(tx, p.name ?? f.name, p.phone ?? f.phone, actor.id);
        await tx.delete(employees).where(eq(employees.technicianId, technicianId));
      }
      const { asTechnician: _, archived, ...fields } = p;
      const next = {
        ...fields, technicianId, updatedAt: new Date(),
        archivedAt: archived === undefined ? f.archivedAt : archived ? (f.archivedAt ?? new Date()) : null,
      };
      await tx.update(employees).set(next).where(eq(employees.id, id));
      // A file that is off or archived takes its technician off the work-order pickers, and back on; so does the «بيشتغل على العربيات» switch.
      // Only a real change touches it: the edit form resends `active`, and a resent «on» must not undo a switch that is off.
      const active = (p.active ?? f.active) && !next.archivedAt && p.asTechnician !== false;
      const fileChanged = (p.active !== undefined && p.active !== f.active) || (archived !== undefined && archived !== !!f.archivedAt);
      if (technicianId && (fileChanged || p.asTechnician !== undefined || technicianId !== f.technicianId)) {
        await tx.update(technicians).set({ active, updatedAt: new Date() }).where(eq(technicians.id, technicianId));
      }
      // A technician left with no file goes off the work-order pickers (every live technician has one file).
      if (f.technicianId && technicianId !== f.technicianId) await tx.update(technicians).set({ active: false, updatedAt: new Date() }).where(eq(technicians.id, f.technicianId));
      const { serverSeq: _s, createdAt: _c, updatedAt: _u, ...before } = f;
      await audit(tx, actor, "employee.update", "employee", id, before, { ...before, ...fields, technicianId, archivedAt: next.archivedAt });
    }).catch((e) => { throw linkTaken(e) ? LINK_USED() : e; });
    return { id };
  });
}
