/** Statement list, direct sale (بيع مباشر, no car), sales returns (مرتجع المبيعات). */
import { and, desc, eq, gte, ilike, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { amountInWords, BILL_READERS, cairoDay, can, deniedMessage, returnValuePt, searchKey, seesPhones, uuidv7, WALK_IN_CUSTOMER_ID, westernDigits, type Totals } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requireAnyPerm, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import {
  customerLedger, customers, docLines, items, itemVariants, paymentMethods, payments, salesReturnLines, salesReturns,
  statements, users, vehicles, workOrders,
} from "../db/schema";
import { AppError, notFound } from "../errors";
import { nextNumber } from "./numbering";
import { hiddenStatements, statementHidden } from "./prices";
import { once } from "./repeat";
import { PaymentIn, recordPayments, totalsFor, validatePayments } from "./statements";
import { guardOverIssue, lineCategory, lockLevel, mainWarehouseId, move } from "./stock";
import { insertCash } from "./cash";
import { int, ptIn, qtyIn } from "../http";


export function salesRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  // Bills: only the switches whose screens show them (BILL_READERS); amounts then follow the price switches (prices.ts).
  app.get("/statements", { preHandler: [auth, requireAnyPerm(BILL_READERS)] }, async (req) => {
    const q = z.object({ q: z.string().max(60).optional(), status: z.enum(["final", "cancelled"]).optional(), kind: z.enum(["statement", "direct_sale", "byte"]).optional(), from: z.iso.date().optional(), to: z.iso.date().optional(), customerId: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(20000).default(200) }).parse(req.query);
    const key = q.q ? searchKey(q.q) : "";
    const rows = await db.select({ s: statements, c: { id: customers.id, name: customers.name }, v: { id: vehicles.id, plateType: vehicles.plateType, plateLetters: vehicles.plateLetters, plateDigits: vehicles.plateDigits }, woNumber: workOrders.number, by: users.displayName })
      .from(statements).innerJoin(customers, eq(customers.id, statements.customerId)).leftJoin(vehicles, eq(vehicles.id, statements.vehicleId))
      .leftJoin(workOrders, eq(workOrders.id, statements.workOrderId)).leftJoin(users, eq(users.id, statements.createdBy))
      .where(and(
        q.status ? eq(statements.status, q.status) : undefined, q.kind ? eq(statements.kind, q.kind) : undefined, q.customerId ? eq(statements.customerId, q.customerId) : undefined,
        q.from ? gte(statements.statementDate, q.from) : undefined, q.to ? lte(statements.statementDate, q.to) : undefined,
        key ? or(sql`${statements.number}::text like ${"%" + key + "%"}`, ilike(customers.nameKey, `%${key}%`), ilike(vehicles.plateKey, `%${key}%`)) : undefined,
      )).orderBy(desc(statements.statementDate), desc(statements.createdAt)).limit(q.limit);
    const ids = rows.map((r) => r.s.id);
    const pays = ids.length ? await db.select({ statementId: payments.statementId, methodId: payments.methodId, net: sql<string>`sum(${payments.amountPt})` }).from(payments).where(inArray(payments.statementId, ids)).groupBy(payments.statementId, payments.methodId) : [];
    const methods = await db.select().from(paymentMethods);
    const hidden = await hiddenStatements(db, actorOf(req), rows.map(({ s }) => s));
    return rows.map(({ s, c, v, woNumber, by }) => {
      const mine = pays.filter((p) => p.statementId === s.id && Number(p.net) > 0);
      const paidPt = mine.filter((p) => !methods.find((m) => m.id === p.methodId)?.isCredit).reduce((a, p) => a + Number(p.net), 0);
      const off = hidden.has(s.id);
      return {
        id: s.id, number: s.number, kind: s.kind, status: s.status, date: s.statementDate, exitAt: s.exitAt, amountDuePt: off ? null : s.amountDuePt, paidPt: off ? null : paidPt,
        methods: mine.map((p) => p.methodId), customer: s.buyerName ? { ...c, name: s.buyerName } : c, vehicle: v?.id ? v : null, workOrderNumber: woNumber, by, ...(off ? { pricesHidden: true } : {}),
      };
    });
  });

  /*
   * Direct sale: a statement with its own lines and number series, no car or work order.
   * Phase L: with no customerId the buyer is a counter buyer, a typed name and mobile kept on the statement, and the sale hangs
   * on the hidden «عميل كاونتر». A counter buyer pays in full, never آجل. A typed line «بند حر» needs labor.free, as on work orders.
   */
  const COUNTER_NAME = "عميل كاونتر";
  const CatalogLine = z.object({ variantId: z.uuid(), qtyMilli: qtyIn.positive() });
  const FreeLine = z.object({ name: z.string().trim().min(2, "اكتب اسم البند.").max(80), category: z.enum(["service", "part", "labor"]), qtyMilli: qtyIn.positive(), unitPricePt: ptIn.nonnegative() });
  const DirectSale = z.object({
    id: z.uuid(),
    customerId: z.uuid().optional(),
    buyerName: z.string().trim().max(80).optional(),
    buyerMobile: z.string().trim().max(20).optional(),
    lines: z.array(z.union([CatalogLine, FreeLine])).min(1).max(50),
    payments: z.array(PaymentIn).max(10),
    /** Selling more than the shelf holds (D-42, as on work orders): engineers are refused, admins give this reason. */
    reason: z.string().trim().max(300).optional(),
  });
  app.post("/direct-sales", { preHandler: [auth, requirePerm("statement.create")] }, async (req, reply) => {
    const d = DirectSale.parse(req.body);
    const actor = actorOf(req);
    if (d.lines.some((l) => !("variantId" in l)) && !can(actor, "labor.free")) throw new AppError(403, "forbidden", deniedMessage("labor.free"));
    const counter = !d.customerId || d.customerId === WALK_IN_CUSTOMER_ID;
    const customerId = counter ? WALK_IN_CUSTOMER_ID : d.customerId!;
    const buyer = counter ? { buyerName: d.buyerName || COUNTER_NAME, buyerMobile: d.buyerMobile ? westernDigits(d.buyerMobile) : null } : {};
    // A repeat of the sale id (a lost answer, the queue sending it again) answers the first sale and sells nothing more.
    const { body: res } = await once(db, actor, statements, d.id, async (tx) => {
      const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
      if (!c) throw notFound("العميل");
      const lines = [];
      for (const l of d.lines) {
        if (!("variantId" in l)) { lines.push({ category: l.category, qtyMilli: l.qtyMilli, unitPricePt: l.unitPricePt, name: l.name, row: null }); continue; }
        const [row] = await tx.select({ v: itemVariants, i: items }).from(itemVariants).innerJoin(items, eq(items.id, itemVariants.itemId)).where(eq(itemVariants.id, l.variantId));
        if (!row || row.v.archivedAt || !row.v.active) throw notFound("الصنف");
        lines.push({ category: lineCategory(row.i), qtyMilli: l.qtyMilli, unitPricePt: row.v.sellPricePt, name: row.i.nameAr, row });
      }
      const totals = await totalsFor(tx, lines, {}, false);
      if (totals.amountDuePt <= 0) throw new AppError(422, "zero_sale", "إجمالي البيع صفر. اكتب سعر البند.");
      if (counter) {
        const all = await tx.select().from(paymentMethods);
        if (d.payments.some((p) => all.find((m) => m.id === p.methodId)?.isCredit))
          throw new AppError(422, "counter_credit", "البيع لعميل كاونتر لازم يتدفع كامل. اختار عميل مسجل عشان الآجل.");
      }
      const methods = await validatePayments(tx, d.payments, totals.amountDuePt);
      const number = await nextNumber(tx, "direct_sale");
      const now = new Date();
      await tx.insert(statements).values({ id: d.id, number, kind: "direct_sale", customerId, ...buyer, statementDate: cairoDay(now), exitAt: now, discounts: {}, totals, amountDuePt: totals.amountDuePt, createdBy: actor.id, deviceId: actor.deviceId ?? null });
      for (const l of lines) {
        const lineId = uuidv7();
        const it = l.row;
        // A typed line has no item: no stock, saved by name and price only.
        await tx.insert(docLines).values({
          id: lineId, statementId: d.id, category: l.category, itemId: it?.i.id ?? null, variantId: it?.v.id ?? null, code: it?.i.code ?? null, name: l.name, grade: it?.v.grade ?? null,
          unit: it?.i.unit ?? null, qtyMilli: l.qtyMilli, unitPricePt: l.unitPricePt, stockQtyMilli: it?.i.trackStock ? l.qtyMilli : 0, createdBy: actor.id,
        });
        if (it?.i.trackStock) {
          const lvl = await lockLevel(tx, it.v.id, await mainWarehouseId(tx));
          await guardOverIssue(tx, actor, { variantId: it.v.id, availableMilli: lvl.qtyMilli, qtyMilli: l.qtyMilli, reason: d.reason, statementId: d.id });
          await move(tx, actor, { variantId: it.v.id, qtyMilli: -l.qtyMilli, kind: "sale_out", refType: "doc_line", refId: lineId });
        }
      }
      await tx.insert(customerLedger).values({ id: uuidv7(), customerId, amountPt: totals.amountDuePt, kind: "statement", refType: "statement", refId: d.id, createdBy: actor.id });
      await recordPayments(tx, actor, { id: d.id, customerId }, d.payments, methods, "statement");
      await audit(tx, actor, "directSale.create", "statement", d.id, null, { number, amountDuePt: totals.amountDuePt, ...buyer });
      return { id: d.id, number, totals, amountInWords: amountInWords(totals.amountDuePt) };
    }, (st) => {
      if (st.kind !== "direct_sale") throw new AppError(409, "foreign_id", "رقم التغيير ده مستخدم لتغيير تاني.");
      return { id: st.id, number: st.number, totals: st.totals as Totals, amountInWords: amountInWords(st.amountDuePt) };
    });
    reply.status(201);
    return res;
  });

  /** searchKey() in SQL, for the typed buyer name (no key column): drop marks, tatweel, spaces and dots; one form per letter. */
  const keyOf = (col: typeof statements.buyerName) =>
    sql`lower(translate(regexp_replace(coalesce(${col}, ''), ${"[ً-ٰـ \t._/-]"}, '', 'g'), 'أإآٱةىؤئ', 'ااااهيوي'))`;

  /** «سجل البيع المباشر»: direct sales newest first, with the buyer (typed or registered), items and amounts; old-price rules apply. */
  app.get("/direct-sales", { preHandler: [auth, requirePerm("statement.create")] }, async (req) => {
    const q = z.object({ q: z.string().max(60).optional(), from: z.iso.date().optional(), to: z.iso.date().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const key = searchKey(q.q ?? "");
    const like = `%${key}%`;
    const phones = seesPhones(actorOf(req)); // no number search for someone who may not see the numbers
    const rows = await db.select({ s: statements, c: { name: customers.name, mobile: customers.mobile } }).from(statements).innerJoin(customers, eq(customers.id, statements.customerId))
      .where(and(
        eq(statements.kind, "direct_sale"), q.from ? gte(statements.statementDate, q.from) : undefined, q.to ? lte(statements.statementDate, q.to) : undefined,
        key ? or(sql`${statements.number}::text like ${like}`, sql`${keyOf(statements.buyerName)} like ${like}`, phones ? ilike(statements.buyerMobile, like) : undefined, ilike(customers.nameKey, like), phones ? ilike(customers.mobile, like) : undefined) : undefined,
      )).orderBy(desc(statements.statementDate), desc(statements.createdAt)).limit(q.limit);
    const ids = rows.map((r) => r.s.id);
    const lines = ids.length ? await db.select({ statementId: docLines.statementId, name: docLines.name }).from(docLines).where(and(inArray(docLines.statementId, ids), isNull(docLines.archivedAt))).orderBy(docLines.createdAt) : [];
    const pays = ids.length ? await db.select({ statementId: payments.statementId, methodId: payments.methodId, net: sql<string>`sum(${payments.amountPt})` }).from(payments).where(inArray(payments.statementId, ids)).groupBy(payments.statementId, payments.methodId) : [];
    const methods = await db.select().from(paymentMethods);
    const hidden = await hiddenStatements(db, actorOf(req), rows.map(({ s }) => s));
    return rows.map(({ s, c }) => {
      const names = lines.filter((l) => l.statementId === s.id).map((l) => l.name);
      const paidPt = pays.filter((p) => p.statementId === s.id && Number(p.net) > 0 && !methods.find((m) => m.id === p.methodId)?.isCredit).reduce((a, p) => a + Number(p.net), 0);
      const off = hidden.has(s.id);
      return {
        id: s.id, number: s.number, date: s.statementDate, exitAt: s.exitAt, status: s.status, counter: s.customerId === WALK_IN_CUSTOMER_ID,
        buyer: s.buyerName ?? c.name, mobile: s.buyerMobile ?? c.mobile, items: names.slice(0, 4).join("، "), lineCount: names.length,
        amountDuePt: off ? null : s.amountDuePt, paidPt: off ? null : paidPt, ...(off ? { pricesHidden: true } : {}),
      };
    });
  });

  /** Counter buyers seen before (their own list, apart from the customers): name and mobile, most recent first. */
  app.get("/direct-sales/buyers", { preHandler: [auth, requirePerm("statement.create")] }, async (req) => {
    const { q } = z.object({ q: z.string().max(60).optional() }).parse(req.query);
    const key = searchKey(q ?? "");
    const digits = seesPhones(actorOf(req)) ? westernDigits(q ?? "").replace(/\D/g, "") : "";
    const last = sql`max(${statements.createdAt})`;
    const rows = await db.select({ name: statements.buyerName, mobile: statements.buyerMobile }).from(statements)
      .where(and(
        eq(statements.kind, "direct_sale"), eq(statements.customerId, WALK_IN_CUSTOMER_ID), isNotNull(statements.buyerName),
        // The default name with no mobile says nothing about who it was.
        sql`not (${statements.buyerName} = ${COUNTER_NAME} and ${statements.buyerMobile} is null)`,
        key ? or(sql`${keyOf(statements.buyerName)} like ${`%${key}%`}`, digits ? ilike(statements.buyerMobile, `%${digits}%`) : undefined) : undefined,
      )).groupBy(statements.buyerName, statements.buyerMobile).orderBy(sql`${last} desc`).limit(8);
    return rows;
  });

  /**
   * Sales return (Admin). Value per line = qty × unit price, less the line's share of its category discount
   * (proportional, D-59, to confirm with Aslam), plus its share of the tax paid. Parts go back to stock; refund in cash or as customer credit.
   * The line keeps its quantity: what was returned is counted from the return lines (cancel, edit and reopen leave it alone).
   */
  const Return = z.object({
    id: z.uuid(),
    statementId: z.uuid(),
    lines: z.array(z.object({ lineId: z.uuid(), qtyMilli: qtyIn.positive() })).min(1).max(50),
    refundMethodId: z.string(),
    reason: z.string().trim().min(3, "اكتب سبب المرتجع.").max(300),
  });
  app.post("/sales-returns", { preHandler: [auth, requirePerm("salesReturn.manage")] }, async (req, reply) => {
    const r = Return.parse(req.body);
    const actor = actorOf(req);
    // A repeat of the same return id (double tap, lost answer) gets the saved return back and moves nothing again.
    const { body: res } = await once(db, actor, salesReturns, r.id, async (tx) => {
      const [st] = await tx.select().from(statements).where(eq(statements.id, r.statementId)).for("update");
      if (!st) throw notFound("البيان");
      if (st.kind === "byte") throw new AppError(409, "byte_statement", "هذا بيان قديم من بايت للأرشيف فقط، ولا يُعمل منه مرتجع.");
      if (st.status === "cancelled") throw new AppError(409, "cancelled", "البيان ملغي. لا يمكن عمل مرتجع منه.");
      // The return's value is an amount of the statement: a user who may not see its prices cannot make one.
      if (await statementHidden(tx, actor, st.id)) throw new AppError(403, "prices_hidden", "الأسعار القديمة مخفية لحسابك. المرتجع من البيان ده يعمله حد يشوف أسعاره.");
      const [m] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, r.refundMethodId));
      if (!m || !m.active) throw new AppError(422, "bad_method", "اختر طريقة رد المبلغ.");
      // The hidden «عميل كاونتر» has no account to hold a credit: a counter buyer gets the money back.
      if (m.isCredit && st.customerId === WALK_IN_CUSTOMER_ID) throw new AppError(422, "counter_credit", "عميل الكاونتر بياخد فلوسه. اختار طريقة رد غير الآجل.");
      const totals = (st.totals ?? {}) as Partial<Totals>;
      let total = 0;
      const out: { lineId: string; variantId: string | null; qtyMilli: number; valuePt: number }[] = [];
      for (const rl of r.lines) {
        const [line] = await tx.select().from(docLines).where(and(eq(docLines.id, rl.lineId), eq(docLines.statementId, st.id), isNull(docLines.archivedAt)));
        if (!line) throw notFound("بند البيان");
        const [{ saved }] = await tx.select({ saved: sql<string>`coalesce(sum(${salesReturnLines.qtyMilli}), 0)` }).from(salesReturnLines).where(eq(salesReturnLines.lineId, line.id));
        // The same line twice in one return counts as one.
        const done = Number(saved) + out.filter((o) => o.lineId === line.id).reduce((a, o) => a + o.qtyMilli, 0);
        if (rl.qtyMilli > line.qtyMilli - done) throw new AppError(422, "over_return", `الكمية المرتجعة من «${line.name}» أكبر من المباع.`);
        const value = returnValuePt(totals, line, done, rl.qtyMilli);
        total += value;
        out.push({ lineId: line.id, variantId: line.variantId, qtyMilli: rl.qtyMilli, valuePt: value });
        // Only what is still out for the line comes back to the shelf.
        const back = line.stockQtyMilli && line.variantId ? Math.min(rl.qtyMilli, line.stockQtyMilli - done) : 0;
        if (back > 0) await move(tx, actor, { variantId: line.variantId!, qtyMilli: back, kind: "sales_return", refType: "sales_return", refId: r.id, reason: r.reason });
      }
      const number = await nextNumber(tx, "sales_return");
      await tx.insert(salesReturns).values({ id: r.id, number, statementId: st.id, customerId: st.customerId, totalPt: total, refundMethodId: m.id, reason: r.reason, createdBy: actor.id });
      await tx.insert(salesReturnLines).values(out.map((o) => ({ id: uuidv7(), returnId: r.id, ...o })));
      // The customer owes less; if money goes back to them, it leaves the drawer.
      await tx.insert(customerLedger).values({ id: uuidv7(), customerId: st.customerId, amountPt: -total, kind: "sales_return", refType: "sales_return", refId: r.id, createdBy: actor.id });
      if (!m.isCredit) {
        const pid = uuidv7();
        await tx.insert(payments).values({ id: pid, statementId: st.id, customerId: st.customerId, methodId: m.id, amountPt: -total, kind: "refund", paidAt: new Date(), createdBy: actor.id });
        await tx.insert(customerLedger).values({ id: uuidv7(), customerId: st.customerId, amountPt: total, kind: "refund", refType: "payment", refId: pid, createdBy: actor.id });
        if (m.isCash) await insertCash(tx, { id: uuidv7(), amountPt: -total, kind: "refund", refType: "sales_return", refId: r.id, createdBy: actor.id });
      }
      await audit(tx, actor, "salesReturn.create", "statement", st.id, null, { number, totalPt: total, lines: out, reason: r.reason });
      return { id: r.id, number, totalPt: total };
    }, (prev) => ({ id: prev.id, number: prev.number, totalPt: prev.totalPt }));
    reply.status(201);
    return res;
  });

  /**
   * The returns of one statement, for its screen and the return screen: quantity returned per line, each return with its
   * lines, who made it and how the money went back, and how much of it went back through a payment method (not credit).
   * Old prices (phase L): the quantities stay, every amount is null.
   */
  app.get("/statements/:id/returns", { preHandler: auth }, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const [st] = await db.select({ id: statements.id }).from(statements).where(eq(statements.id, id));
    if (!st) throw notFound("البيان");
    const heads = await db.select({ r: salesReturns, by: users.displayName, isCredit: paymentMethods.isCredit }).from(salesReturns)
      .innerJoin(paymentMethods, eq(paymentMethods.id, salesReturns.refundMethodId)).leftJoin(users, eq(users.id, salesReturns.createdBy))
      .where(eq(salesReturns.statementId, id)).orderBy(salesReturns.createdAt, salesReturns.number);
    const lines = heads.length ? await db.select({ returnId: salesReturnLines.returnId, lineId: salesReturnLines.lineId, name: docLines.name, qtyMilli: salesReturnLines.qtyMilli, valuePt: salesReturnLines.valuePt })
      .from(salesReturnLines).innerJoin(docLines, eq(docLines.id, salesReturnLines.lineId)).where(inArray(salesReturnLines.returnId, heads.map((h) => h.r.id))).orderBy(salesReturnLines.createdAt) : [];
    const off = await statementHidden(db, actorOf(req), id);
    const amt = (pt: number) => (off ? null : pt);
    const returned: Record<string, number> = {};
    for (const l of lines) returned[l.lineId] = (returned[l.lineId] ?? 0) + l.qtyMilli;
    return {
      returned,
      totalPt: amt(heads.reduce((a, h) => a + h.r.totalPt, 0)),
      paidBackPt: amt(heads.filter((h) => !h.isCredit).reduce((a, h) => a + h.r.totalPt, 0)),
      returns: heads.map(({ r, by }) => ({
        id: r.id, number: r.number, createdAt: r.createdAt, by, refundMethodId: r.refundMethodId, totalPt: amt(r.totalPt), reason: r.reason,
        lines: lines.filter((l) => l.returnId === r.id).map((l) => ({ lineId: l.lineId, name: l.name, qtyMilli: l.qtyMilli, valuePt: amt(l.valuePt) })),
      })),
      ...(off ? { pricesHidden: true as const } : {}),
    };
  });
}
