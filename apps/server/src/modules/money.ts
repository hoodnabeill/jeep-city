/** Cash drawer, expenses, bonuses (Admin) and the home dashboard. */
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { cairoDay, can, uuidv7 } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import {
  bonuses, cashMovements, cashSessions, customerLedger, docLines, employees, expenseCategories, expenses, itemVariants, items, paymentMethods, statements, stockLevels, technicians, users, workOrders,
} from "../db/schema";
import { AppError, notFound } from "../errors";
import { int, ptIn } from "../http";
import { findEmployee, oneOf } from "./employees";
import { once } from "./repeat";
import { dbNow, insertCash } from "./cash";


async function openSession(db: Db) {
  const [s] = await db.select().from(cashSessions).where(isNull(cashSessions.closedAt)).orderBy(desc(cashSessions.openedAt)).limit(1);
  return s ?? null;
}

/**
 * Where a session's count starts: the previous session's close, so cash taken while the drawer was closed lands in the
 * next session instead of in none. The first session ever starts at its own opening.
 */
async function startOf(db: Db, s: typeof cashSessions.$inferSelect) {
  const [prev] = await db.select({ closedAt: cashSessions.closedAt }).from(cashSessions)
    .where(and(lte(cashSessions.closedAt, s.openedAt), sql`${cashSessions.id} <> ${s.id}`)).orderBy(desc(cashSessions.closedAt)).limit(1);
  return prev?.closedAt ?? s.openedAt;
}

/** Expected cash = opening + Σ movements from the session's start (see startOf) to its close, or now. */
async function expected(db: Db, s: typeof cashSessions.$inferSelect, until?: Date) {
  const from = await startOf(db, s);
  const [r] = await db.select({ inPt: sql<string>`coalesce(sum(case when ${cashMovements.amountPt} > 0 then ${cashMovements.amountPt} end), 0)`, outPt: sql<string>`coalesce(sum(case when ${cashMovements.amountPt} < 0 then -${cashMovements.amountPt} end), 0)` })
    .from(cashMovements).where(and(gte(cashMovements.movedAt, from), until ? lt(cashMovements.movedAt, until) : undefined));
  const inPt = Number(r.inPt), outPt = Number(r.outPt);
  return { inPt, outPt, expectedPt: s.openingPt + inPt - outPt };
}

/** Open and close take this lock first, so two taps at once can never open two drawers or close one twice. */
const lockDrawer = (tx: Db) => tx.execute(sql`lock table cash_sessions in exclusive mode`);

export function moneyRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const cash = [auth, requirePerm("cash.manage")];

  app.get("/cash/current", { preHandler: cash }, async () => {
    const s = await openSession(db);
    if (!s) return { open: false };
    const from = await startOf(db, s);
    const moves = await db.select({ m: cashMovements, by: users.displayName }).from(cashMovements).leftJoin(users, eq(users.id, cashMovements.createdBy)).where(gte(cashMovements.movedAt, from)).orderBy(asc(cashMovements.movedAt));
    // whileClosed: taken between the last close and this opening; it counts in this session.
    return { open: true, session: s, ...(await expected(db, s)), movements: moves.map(({ m, by }) => ({ ...m, by, whileClosed: m.movedAt < s.openedAt })) };
  });

  app.post("/cash/open", { preHandler: cash }, async (req, reply) => {
    const { openingPt } = z.object({ openingPt: ptIn.nonnegative() }).parse(req.body);
    const id = uuidv7();
    await db.transaction(async (tx) => {
      await lockDrawer(tx);
      if (await openSession(tx)) throw new AppError(409, "already_open", "يومية الصندوق مفتوحة بالفعل.");
      // The same database clock as closedAt and every cash movement (see cash.ts), so a session never starts before the close it follows.
      await tx.insert(cashSessions).values({ id, openedAt: await dbNow(tx), openingPt, createdBy: actorOf(req).id });
      await audit(tx, actorOf(req), "cash.open", "cash_session", id, null, { openingPt });
    });
    reply.status(201);
    return { id };
  });

  app.post("/cash/close", { preHandler: cash }, async (req) => {
    const p = z.object({ countedPt: ptIn.nonnegative(), note: z.string().trim().max(500).optional() }).parse(req.body);
    return db.transaction(async (tx) => {
      await lockDrawer(tx);
      // Payments write cash in their own transactions: wait for the ones writing now and hold new ones until this close
      // commits. Their moved_at comes from this same clock at insert (see cash.ts), so each lands before the close or after it.
      await tx.execute(sql`lock table cash_movements in share mode`);
      const s = await openSession(tx);
      if (!s) throw new AppError(409, "not_open", "لا توجد يومية مفتوحة.");
      const now = await dbNow(tx);
      const e = await expected(tx, s, now);
      const diff = p.countedPt - e.expectedPt;
      if (diff !== 0 && !p.note) throw new AppError(422, "note_required", "يوجد فرق بين المفروض والفعلي. اكتب سبب الفرق.", { expectedPt: e.expectedPt, differencePt: diff });
      await tx.update(cashSessions).set({ closedAt: now, closedBy: actorOf(req).id, expectedPt: e.expectedPt, countedPt: p.countedPt, differencePt: diff, note: p.note ?? null, updatedAt: now }).where(eq(cashSessions.id, s.id));
      await audit(tx, actorOf(req), "cash.close", "cash_session", s.id, null, { expectedPt: e.expectedPt, countedPt: p.countedPt, differencePt: diff, note: p.note });
      return { id: s.id, ...e, countedPt: p.countedPt, differencePt: diff };
    });
  });

  app.get("/cash/sessions", { preHandler: cash }, async () => db.select().from(cashSessions).orderBy(desc(cashSessions.openedAt)).limit(60));

  app.post("/cash/movements", { preHandler: cash }, async (req, reply) => {
    const m = z.object({ id: z.uuid().optional(), kind: z.enum(["deposit", "withdrawal"]), amountPt: ptIn.positive(), note: z.string().trim().min(2).max(300) }).parse(req.body);
    const actor = actorOf(req);
    const id = m.id ?? uuidv7();
    const r = await once(db, actor, cashMovements, m.id, async (tx) => {
      await insertCash(tx, { id, amountPt: m.kind === "deposit" ? m.amountPt : -m.amountPt, kind: m.kind, note: m.note, createdBy: actor.id });
      await audit(tx, actor, `cash.${m.kind}`, "cash_movement", id, null, m);
      return { id };
    }, (row) => ({ id: row.id }));
    reply.status(r.repeat ? 200 : 201);
    return r.body;
  });

  app.get("/expense-categories", { preHandler: cash }, async () => db.select().from(expenseCategories).where(isNull(expenseCategories.archivedAt)).orderBy(expenseCategories.name));
  app.post("/expense-categories", { preHandler: cash }, async (req, reply) => {
    const { name, outside } = z.object({ name: z.string().trim().min(2).max(60), outside: z.boolean().default(false) }).parse(req.body);
    const id = uuidv7();
    await db.insert(expenseCategories).values({ id, name, outside, createdBy: actorOf(req).id });
    reply.status(201);
    return { id };
  });
  app.get("/expenses", { preHandler: cash }, async (req) => {
    const q = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional(), workOrderId: z.uuid().optional() }).parse(req.query);
    // `billedPt`: the price of the service line it billed, null when not billed or that line was removed from the work order.
    return db.select({ e: expenses, category: expenseCategories.name, outside: expenseCategories.outside, method: paymentMethods.label, workOrderNumber: workOrders.number, billedPt: docLines.unitPricePt })
      .from(expenses).innerJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId)).leftJoin(paymentMethods, eq(paymentMethods.id, expenses.paymentMethodId))
      .leftJoin(workOrders, eq(workOrders.id, expenses.workOrderId)).leftJoin(docLines, and(eq(docLines.id, expenses.billLineId), isNull(docLines.archivedAt)))
      .where(and(q.from ? sql`(${expenses.spentAt} at time zone 'Africa/Cairo')::date >= ${q.from}::date` : undefined, q.to ? sql`(${expenses.spentAt} at time zone 'Africa/Cairo')::date <= ${q.to}::date` : undefined,
        q.workOrderId ? eq(expenses.workOrderId, q.workOrderId) : undefined)).orderBy(desc(expenses.spentAt)).limit(500);
  });
  app.post("/expenses", { preHandler: cash }, async (req, reply) => {
    const e = z.object({
      id: z.uuid().optional(), categoryId: z.uuid(), amountPt: ptIn.positive(), spentAt: z.iso.datetime().optional(), paidBy: z.string().trim().max(60).optional(), notes: z.string().max(500).optional(), fromCash: z.boolean().default(true), fileId: z.uuid().optional(),
      /** Phase K outside costs: the car it was spent on, who was paid, how, and the price billed to the customer on that work order. */
      workOrderId: z.uuid().optional(), supplier: z.string().trim().max(100).optional(), paymentMethodId: z.string().min(1).max(40).optional(), billPricePt: ptIn.positive().optional(),
    }).parse(req.body);
    const actor = actorOf(req);
    const id = e.id ?? uuidv7();
    const r = await once(db, actor, expenses, e.id, async (tx) => {
      const [cat] = await tx.select().from(expenseCategories).where(eq(expenseCategories.id, e.categoryId));
      if (!cat) throw notFound("بند المصروف");
      // Only a sent method is checked: an old or queued body (none) saves exactly as before, a drawer one as cash.
      let method: string | null = e.fromCash ? "cash" : null;
      if (e.paymentMethodId) {
        const [m] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, e.paymentMethodId));
        if (!m || !m.active || m.isCredit) throw new AppError(422, "bad_method", "طريقة الدفع دي مش متاحة.");
        if (e.fromCash && !m.isCash) throw new AppError(422, "not_cash", `${m.label} مش بيعدّي على خزنة المحل. اختار «من برا الخزنة» أو كاش.`);
        method = m.id;
      }
      if (e.billPricePt && !e.workOrderId) throw new AppError(422, "bill_needs_wo", "اختار أمر الشغل اللي المصروف يتحسب عليه.");
      let billLineId: string | null = null;
      if (e.workOrderId) {
        const [wo] = await tx.select().from(workOrders).where(and(eq(workOrders.id, e.workOrderId), isNull(workOrders.archivedAt))).for("update");
        if (!wo) throw notFound("أمر الشغل");
        if (e.billPricePt) {
          if (wo.status !== "open" && wo.status !== "ready") throw new AppError(409, "work_order_closed", "أمر الشغل مقفول. مينفعش يتحسب عليه حاجة. ضيفها على البيان من الإدارة.");
          billLineId = uuidv7();
          const what = [e.supplier, e.notes?.trim()].find((x) => x);
          await tx.insert(docLines).values({ id: billLineId, workOrderId: wo.id, category: "service", name: what ? `${cat.name} · ${what}` : cat.name, qtyMilli: 1000, unitPricePt: e.billPricePt, createdBy: actor.id, deviceId: actor.deviceId ?? null });
        }
      }
      const at = e.spentAt ? new Date(e.spentAt) : new Date();
      // Phase J rule, kept: while a session is open a cash expense is dated within it (the drawer itself counts it when it is recorded).
      const s = e.fromCash && e.spentAt ? await openSession(tx) : null;
      if (s && at < s.openedAt) throw new AppError(400, "before_session", "مصروف من الصندوق لازم يكون بتاريخ النهارده بعد فتح اليومية. لو اتدفع قبل كده سجله «من برا الصندوق».");
      await tx.insert(expenses).values({ id, categoryId: e.categoryId, amountPt: e.amountPt, spentAt: at, paidBy: e.paidBy ?? null, notes: e.notes ?? null, fromCash: e.fromCash, fileId: e.fileId ?? null,
        workOrderId: e.workOrderId ?? null, supplier: e.supplier || null, paymentMethodId: method, billLineId, createdBy: actor.id });
      // The cash leaves the drawer now, whatever spentAt says (spentAt stays for the reports).
      if (e.fromCash) await insertCash(tx, { id: uuidv7(), amountPt: -e.amountPt, kind: "expense", refType: "expense", refId: id, note: cat.name, createdBy: actor.id });
      await audit(tx, actor, "expense.create", "expense", id, null, e);
      return billLineId ? { id, billLineId } : { id };
    }, (row) => (row.billLineId ? { id: row.id, billLineId: row.billLineId } : { id: row.id }));
    reply.status(r.repeat ? 200 : 201);
    return r.body;
  });

  app.get("/bonuses", { preHandler: [auth, requirePerm("bonus.manage")] }, async (req) => {
    const q = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }).parse(req.query);
    const where = and(q.from ? sql`(${bonuses.givenAt} at time zone 'Africa/Cairo')::date >= ${q.from}::date` : undefined, q.to ? sql`(${bonuses.givenAt} at time zone 'Africa/Cairo')::date <= ${q.to}::date` : undefined);
    const rows = await db.select({ b: bonuses, emp: employees.name, user: users.displayName, tech: technicians.name }).from(bonuses).leftJoin(employees, eq(employees.id, bonuses.employeeId)).leftJoin(users, eq(users.id, bonuses.userId)).leftJoin(technicians, eq(technicians.id, bonuses.technicianId)).where(where).orderBy(desc(bonuses.givenAt));
    const totals = new Map<string, number>();
    for (const r of rows) { const name = r.emp ?? r.user ?? r.tech ?? "—"; totals.set(name, (totals.get(name) ?? 0) + r.b.amountPt); }
    return { rows: rows.map((r) => ({ ...r.b, person: r.emp ?? r.user ?? r.tech })), totals: [...totals].map(([person, amountPt]) => ({ person, amountPt })) };
  });
  app.post("/bonuses", { preHandler: [auth, requirePerm("bonus.manage")] }, async (req, reply) => {
    const b = z.object({ employeeId: z.uuid().optional(), userId: z.uuid().optional(), technicianId: z.uuid().optional(), amountPt: ptIn.positive(), givenAt: z.iso.date().optional(), reason: z.string().trim().min(2).max(200), statementId: z.uuid().optional() })
      .refine(oneOf, "اختر موظفًا واحدًا.").parse(req.body);
    const id = uuidv7();
    const f = await findEmployee(db, b);
    await db.insert(bonuses).values({ id, employeeId: f.id, userId: f.userId, technicianId: f.technicianId, amountPt: b.amountPt, givenAt: b.givenAt ? new Date(b.givenAt) : new Date(), reason: b.reason, statementId: b.statementId ?? null, createdBy: actorOf(req).id });
    await audit(db, actorOf(req), "bonus.create", "bonus", id, null, b);
    reply.status(201);
    return { id };
  });

  /* Home dashboard: Admin and engineer see different numbers (D-20). */
  app.get("/dashboard", { preHandler: auth }, async (req) => {
    const actor = actorOf(req);
    const today = cairoDay();
    const inShop = await db.select({ status: workOrders.status, n: sql<number>`count(*)::int`, mine: sql<number>`count(*) filter (where ${workOrders.receptionUserId} = ${actor.id})::int` }).from(workOrders).where(inArray(workOrders.status, ["open", "ready"])).groupBy(workOrders.status);
    const low = await db.select({ n: sql<number>`count(*)::int` }).from(itemVariants).innerJoin(items, eq(items.id, itemVariants.itemId)).leftJoin(stockLevels, eq(stockLevels.variantId, itemVariants.id))
      .where(and(isNull(itemVariants.archivedAt), eq(items.trackStock, true), sql`${itemVariants.minQtyMilli} > 0 and coalesce(${stockLevels.qtyMilli}, 0) <= ${itemVariants.minQtyMilli}`));
    const base = {
      carsInShop: inShop.reduce((a, r) => a + r.n, 0), readyForPickup: inShop.find((r) => r.status === "ready")?.n ?? 0,
      myOpen: inShop.reduce((a, r) => a + r.mine, 0), lowStock: low[0]?.n ?? 0,
    };
    if (!can(actor, "report.view")) return base;
    const [sales] = await db.select({ pt: sql<string>`coalesce(sum(${statements.amountDuePt}), 0)`, n: sql<number>`count(*)::int` }).from(statements).where(and(eq(statements.statementDate, today), eq(statements.status, "final")));
    const s = await openSession(db);
    const [debt] = await db.select({ pt: sql<string>`coalesce(sum(${customerLedger.amountPt}), 0)` }).from(customerLedger);
    return { ...base, salesTodayPt: Number(sales.pt), statementsToday: sales.n, cashInDrawerPt: s ? (await expected(db, s)).expectedPt : null, customerDebtPt: Number(debt.pt) };
  });
}
