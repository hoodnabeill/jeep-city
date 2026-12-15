/** Suppliers, purchase invoices, purchase returns, supplier payments (Admin). Positive supplier balance = the shop owes. */
import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { can, deniedMessage, egyptMobile, LIMIT_MSG, lineValuePt, searchKey, uuidv7 } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import { paymentMethods, purchaseLines, purchases, stockLevels, supplierLedger, suppliers } from "../db/schema";
import { AppError, notFound } from "../errors";
import { nextNumber } from "./numbering";
import { move } from "./stock";
import { supplierBalancePt } from "./ledger";
import { once } from "./repeat";
import { insertCash } from "./cash";
import { Id, int, opt, ptIn, qtyIn } from "../http";

const SupplierIn = z.object({ id: z.uuid().optional(), name: z.string().trim().min(2).max(120), contact: opt(80), phone: opt(30), whatsapp: opt(30), address: opt(200), notes: opt(1000), openingBalancePt: ptIn.optional(), paymentMethodId: z.string().max(40).nullable().optional(), paymentDetails: opt(300) });

/** The usual method of a supplier: an active real (non-credit) payment method, or none. */
async function checkUsualMethod(tx: Db, methodId: string | null | undefined) {
  if (!methodId) return;
  const [m] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, methodId));
  if (!m || !m.active || m.isCredit) throw new AppError(422, "bad_method", "اختر طريقة دفع فعلية للمورد.");
}

type PayOpts = { reference?: string; note?: string; fromCash?: boolean; paidAt?: Date; ledgerId?: string };
/**
 * Money paid to a supplier: one ledger row with how it was paid. Only cash taken from the drawer (`fromCash`, default on)
 * writes a cash movement; other methods, and cash from outside the drawer, never touch it. `ledgerId`: a supplier payment's body id (phase F).
 */
async function payOut(tx: Db, actor: { id: string }, supplierId: string, methodId: string, amountPt: number, refType: string, refId: string, o: PayOpts = {}) {
  const [m] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, methodId));
  if (!m || !m.active || m.isCredit) throw new AppError(422, "bad_method", "اختر طريقة دفع فعلية للمورد.");
  if (m.needsReference && !o.reference) throw new AppError(422, "reference_required", `اكتب رقم المرجع لدفعة ${m.label}.`);
  const fromCash = m.isCash && (o.fromCash ?? true);
  const now = new Date();
  await tx.insert(supplierLedger).values({ id: o.ledgerId ?? uuidv7(), supplierId, amountPt: -amountPt, kind: "payment", refType, refId, methodId, reference: o.reference ?? null, note: o.note ?? null, fromCash, paidAt: o.paidAt ?? now, createdBy: actor.id });
  if (fromCash) await insertCash(tx, { id: uuidv7(), amountPt: -amountPt, kind: "supplier_payment", refType, refId, note: o.reference ?? null, createdBy: actor.id });
}

/** A repeat of a purchase or a return answers from the stored row. */
const stored = (p: typeof purchases.$inferSelect) => ({ id: p.id, number: p.number, totalPt: p.totalPt });

export function purchasingRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const manage = [auth, requirePerm("supplier.manage")];

  app.get("/suppliers", { preHandler: manage }, async (req) => {
    const { q } = z.object({ q: z.string().max(60).optional() }).parse(req.query);
    const key = q ? searchKey(q) : "";
    const list = await db.select().from(suppliers).where(and(isNull(suppliers.archivedAt), key ? or(ilike(suppliers.nameKey, `%${key}%`), ilike(suppliers.phone, `%${key}%`)) : undefined)).orderBy(asc(suppliers.name));
    const ids = list.map((s) => s.id);
    const bal = ids.length ? await db.select({ id: supplierLedger.supplierId, b: sql<string>`sum(${supplierLedger.amountPt})` }).from(supplierLedger).where(inArray(supplierLedger.supplierId, ids)).groupBy(supplierLedger.supplierId) : [];
    const last = ids.length ? await db.select({ id: purchases.supplierId, d: sql<string>`max(${purchases.purchaseDate})` }).from(purchases).where(inArray(purchases.supplierId, ids)).groupBy(purchases.supplierId) : [];
    return list.map((s) => ({ ...s, balancePt: Number(bal.find((b) => b.id === s.id)?.b ?? 0), lastPurchase: last.find((l) => l.id === s.id)?.d ?? null, whatsappValid: !!egyptMobile(s.whatsapp ?? "") }));
  });

  app.post("/suppliers", { preHandler: manage }, async (req, reply) => {
    const s = SupplierIn.parse(req.body);
    if (s.whatsapp && !egyptMobile(s.whatsapp)) throw new AppError(422, "bad_whatsapp", "رقم الواتساب غير صحيح. اكتب رقم موبايل مصري مثل 01001234567.");
    const id = s.id ?? uuidv7();
    await db.transaction(async (tx) => {
      await checkUsualMethod(tx, s.paymentMethodId);
      await tx.insert(suppliers).values({ ...s, id, nameKey: searchKey(s.name), openingBalancePt: s.openingBalancePt ?? 0, createdBy: actorOf(req).id });
      if (s.openingBalancePt) await tx.insert(supplierLedger).values({ id: uuidv7(), supplierId: id, amountPt: s.openingBalancePt, kind: "opening", createdBy: actorOf(req).id });
    });
    reply.status(201);
    return { id };
  });

  app.patch("/suppliers/:id", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const s = SupplierIn.partial().omit({ openingBalancePt: true }).parse(req.body);
    if (s.whatsapp && !egyptMobile(s.whatsapp)) throw new AppError(422, "bad_whatsapp", "رقم الواتساب غير صحيح. اكتب رقم موبايل مصري مثل 01001234567.");
    await checkUsualMethod(db, s.paymentMethodId);
    await db.update(suppliers).set({ ...s, ...(s.name ? { nameKey: searchKey(s.name) } : {}), updatedAt: new Date() }).where(eq(suppliers.id, id));
    return { id };
  });

  app.get("/suppliers/:id/ledger", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const rows = await db.select().from(supplierLedger).where(eq(supplierLedger.supplierId, id)).orderBy(asc(supplierLedger.createdAt));
    const pids = [...new Set(rows.filter((r) => r.refType === "purchase" && r.refId).map((r) => r.refId!))];
    const docs = pids.length ? await db.select({ id: purchases.id, number: purchases.number, kind: purchases.kind, supplierRef: purchases.supplierRef }).from(purchases).where(inArray(purchases.id, pids)) : [];
    let bal = 0;
    return rows.map((r) => {
      const d = r.refType === "purchase" ? docs.find((x) => x.id === r.refId) : undefined;
      return { at: r.createdAt, kind: r.kind, refType: r.refType, refId: r.refId, amountPt: r.amountPt, balancePt: (bal += r.amountPt), methodId: r.methodId, reference: r.reference, note: r.note, fromCash: r.fromCash, paidAt: r.paidAt, purchaseNumber: d?.number ?? null, purchaseKind: d?.kind ?? null, supplierRef: d?.supplierRef ?? null };
    });
  });

  /** Open and paid invoices. Payments and returns are not tied to one invoice: all credits pay the oldest debt first, the opening balance before any invoice. */
  app.get("/suppliers/:id/invoices", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const [sup] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, id));
    if (!sup) throw notFound("المورد");
    const rows = await db.select({ kind: supplierLedger.kind, amountPt: supplierLedger.amountPt }).from(supplierLedger).where(eq(supplierLedger.supplierId, id));
    const balancePt = rows.reduce((a, r) => a + r.amountPt, 0);
    let credit = -rows.filter((r) => r.amountPt < 0 && r.kind !== "old_invoice_fix").reduce((a, r) => a + r.amountPt, 0) - rows.filter((r) => r.kind === "refund_received").reduce((a, r) => a + r.amountPt, 0);
    const openingPt = rows.filter((r) => r.kind === "opening").reduce((a, r) => a + r.amountPt, 0);
    const take = (debt: number) => { const t = Math.max(0, Math.min(credit, debt)); credit -= t; return t; };
    const openingPaid = openingPt > 0 ? take(openingPt) : 0;
    const list = await db.select().from(purchases).where(and(eq(purchases.supplierId, id), inArray(purchases.kind, ["invoice", "old"]))).orderBy(asc(purchases.purchaseDate), asc(purchases.createdAt), asc(purchases.number));
    const invoices = list.map((p) => {
      const paidPt = take(p.totalPt);
      const remainingPt = p.totalPt - paidPt;
      return { id: p.id, number: p.number, kind: p.kind, date: p.purchaseDate, supplierRef: p.supplierRef, dueDate: p.dueDate, note: p.note, totalPt: p.totalPt, paidPt, remainingPt, status: remainingPt === 0 ? "paid" : paidPt > 0 ? "partial" : "unpaid" };
    }).reverse();
    return { openingPt, openingRemainingPt: openingPt - openingPaid, balancePt, invoices };
  });

  app.post("/suppliers/:id/payments", { preHandler: [auth, requirePerm("supplier.manage"), requirePerm("cash.manage")] }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const p = z.object({ id: z.uuid().optional(), methodId: z.string(), amountPt: ptIn.positive(), reference: z.string().trim().max(64).optional(), paidAt: z.iso.date().optional(), note: z.string().trim().max(300).optional(), fromCash: z.boolean().optional() }).parse(req.body);
    const actor = actorOf(req);
    const r = await once(db, actor, supplierLedger, p.id, async (tx) => {
      const [s] = await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, id));
      if (!s) throw notFound("المورد");
      const pid = uuidv7();
      await payOut(tx, actor, id, p.methodId, p.amountPt, "supplier_payment", pid, { reference: p.reference, note: p.note, fromCash: p.fromCash, paidAt: p.paidAt ? new Date(`${p.paidAt}T12:00:00+02:00`) : undefined, ledgerId: p.id });
      await audit(tx, actor, "supplier.payment", "supplier", id, null, p);
      return { balancePt: await supplierBalancePt(tx, id) };
    }, async (row, tx) => ({ balancePt: await supplierBalancePt(tx, row.supplierId) }));
    reply.status(r.repeat ? 200 : 201);
    return r.body;
  });

  /** Purchase invoice: stock in at cost (weighted average updates), supplier owes/paid. */
  const PurchaseIn = z.object({
    id: z.uuid(),
    supplierId: z.uuid(),
    purchaseDate: z.iso.date(),
    supplierRef: z.string().trim().max(40).optional(),
    payment: z.enum(["paid", "credit", "partial"]),
    paidPt: ptIn.positive().optional(),
    paidMethodId: z.string().default("cash"),
    paidReference: z.string().trim().max(64).optional(),
    fromCash: z.boolean().optional(),
    lines: z.array(z.object({ variantId: z.uuid(), qtyMilli: qtyIn.positive(), unitCostPt: ptIn.nonnegative() })).min(1).max(200),
  });
  app.post("/purchases", { preHandler: manage }, async (req, reply) => {
    const p = PurchaseIn.parse(req.body);
    const actor = actorOf(req);
    // Paying it now is a supplier payment: the same cash.manage as /suppliers/:id/payments and old invoices.
    if (p.payment !== "credit" && !can(actor, "cash.manage")) throw new AppError(403, "forbidden", deniedMessage("cash.manage"));
    const res = await once(db, actor, purchases, p.id, async (tx) => {
      const [s] = await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, p.supplierId));
      if (!s) throw notFound("المورد");
      const number = await nextNumber(tx, "purchase");
      const total = p.lines.reduce((a, l) => a + lineValuePt(l.qtyMilli, l.unitCostPt), 0);
      if (!Number.isSafeInteger(total)) throw new AppError(422, "total_too_big", LIMIT_MSG.invoiceTotal);
      if (p.payment === "partial" && (p.paidPt === undefined || p.paidPt < 1 || p.paidPt > total - 1)) throw new AppError(422, "bad_paid", "المبلغ المدفوع لازم يكون أكبر من صفر وأقل من إجمالي الفاتورة.");
      const paidPt = p.payment === "paid" ? total : p.payment === "partial" ? p.paidPt! : 0;
      await tx.insert(purchases).values({ id: p.id, number, kind: "invoice", supplierId: p.supplierId, purchaseDate: p.purchaseDate, payment: p.payment, totalPt: total, paidPt, supplierRef: p.supplierRef ?? null, createdBy: actor.id });
      for (const l of p.lines) {
        await tx.insert(purchaseLines).values({ id: uuidv7(), purchaseId: p.id, variantId: l.variantId, qtyMilli: l.qtyMilli, unitCostPt: l.unitCostPt });
        await move(tx, actor, { variantId: l.variantId, qtyMilli: l.qtyMilli, kind: "purchase_in", unitCostPt: l.unitCostPt, refType: "purchase", refId: p.id });
      }
      await tx.insert(supplierLedger).values({ id: uuidv7(), supplierId: p.supplierId, amountPt: total, kind: "purchase", refType: "purchase", refId: p.id, createdBy: actor.id });
      if (paidPt > 0) await payOut(tx, actor, p.supplierId, p.paidMethodId, paidPt, "purchase", p.id, { reference: p.paidReference, fromCash: p.fromCash });
      await audit(tx, actor, "purchase.create", "purchase", p.id, null, { number, totalPt: total, payment: p.payment, paidPt });
      return { id: p.id, number, totalPt: total };
    }, stored);
    reply.status(res.repeat ? 200 : 201);
    return res.body;
  });

  /** An invoice from before the system: money only (no lines, no stock). It can come already part-paid. */
  const OldIn = z.object({
    id: z.uuid(), supplierRef: z.string().trim().max(40).optional(), invoiceDate: z.iso.date(), dueDate: z.iso.date().optional(), amountPt: ptIn.positive(),
    note: z.string().trim().max(300).optional(), paidPt: ptIn.nonnegative().optional(), methodId: z.string().default("cash"), reference: z.string().trim().max(64).optional(), fromCash: z.boolean().optional(),
  });
  app.post("/suppliers/:id/old-invoices", { preHandler: manage }, async (req, reply) => {
    const { id: supplierId } = Id.parse(req.params);
    const o = OldIn.parse(req.body);
    const actor = actorOf(req);
    if ((o.paidPt ?? 0) > o.amountPt) throw new AppError(422, "bad_paid", "المدفوع أكبر من مبلغ الفاتورة.");
    const paidPt = o.paidPt ?? 0;
    if (paidPt > 0 && !can(actor, "cash.manage")) throw new AppError(403, "forbidden", deniedMessage("cash.manage"));
    const res = await once(db, actor, purchases, o.id, async (tx) => {
      const [s] = await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, supplierId));
      if (!s) throw notFound("المورد");
      const number = await nextNumber(tx, "purchase_old");
      await tx.insert(purchases).values({ id: o.id, number, kind: "old", supplierId, purchaseDate: o.invoiceDate, payment: paidPt === 0 ? "credit" : paidPt === o.amountPt ? "paid" : "partial", totalPt: o.amountPt, paidPt, dueDate: o.dueDate ?? null, note: o.note ?? null, supplierRef: o.supplierRef ?? null, createdBy: actor.id });
      await tx.insert(supplierLedger).values({ id: uuidv7(), supplierId, amountPt: o.amountPt, kind: "old_invoice", refType: "purchase", refId: o.id, createdBy: actor.id });
      if (paidPt > 0) await payOut(tx, actor, supplierId, o.methodId, paidPt, "purchase", o.id, { reference: o.reference, fromCash: o.fromCash });
      await audit(tx, actor, "supplier.oldInvoice", "purchase", o.id, null, { number, totalPt: o.amountPt, paidPt });
      return { id: o.id, number, totalPt: o.amountPt };
    }, stored);
    reply.status(res.repeat ? 200 : 201);
    return res.body;
  });

  /** Edit an old invoice. The ledger is append-only: a changed amount adds one `old_invoice_fix` row (new - old). */
  const OldPatch = z.object({ supplierRef: z.string().trim().max(40).optional(), invoiceDate: z.iso.date().optional(), dueDate: z.iso.date().nullable().optional(), note: z.string().trim().max(300).nullable().optional(), amountPt: ptIn.positive().optional() });
  app.patch("/suppliers/:id/old-invoices/:pid", { preHandler: manage }, async (req) => {
    const { id: supplierId, pid } = z.object({ id: z.uuid(), pid: z.uuid() }).parse(req.params);
    const o = OldPatch.parse(req.body);
    const actor = actorOf(req);
    return db.transaction(async (tx) => {
      const [p] = await tx.select().from(purchases).where(and(eq(purchases.id, pid), eq(purchases.supplierId, supplierId), eq(purchases.kind, "old"))).for("update"); // two edits at once: the second sees the first one's total
      if (!p) throw notFound("الفاتورة");
      const paid = p.paidPt ?? 0, total = o.amountPt ?? p.totalPt;
      if (total < paid) throw new AppError(422, "below_paid", "المبلغ أقل من اللي اتدفع وقت تسجيل الفاتورة.");
      const next = { supplierRef: o.supplierRef === undefined ? p.supplierRef : o.supplierRef || null, purchaseDate: o.invoiceDate ?? p.purchaseDate, dueDate: o.dueDate === undefined ? p.dueDate : o.dueDate, note: o.note === undefined ? p.note : o.note || null, totalPt: total, payment: (paid === 0 ? "credit" : paid >= total ? "paid" : "partial") as "credit" | "paid" | "partial" };
      const before = { supplierRef: p.supplierRef, purchaseDate: p.purchaseDate, dueDate: p.dueDate, note: p.note, totalPt: p.totalPt, payment: p.payment };
      if (JSON.stringify(before) === JSON.stringify(next)) return { id: pid, number: p.number, totalPt: p.totalPt };
      await tx.update(purchases).set(next).where(eq(purchases.id, pid));
      if (total !== p.totalPt) await tx.insert(supplierLedger).values({ id: uuidv7(), supplierId, amountPt: total - p.totalPt, kind: "old_invoice_fix", refType: "purchase", refId: pid, note: `تعديل فاتورة قديمة رقم ${p.number}`, createdBy: actor.id });
      await audit(tx, actor, "supplier.oldInvoice.edit", "purchase", pid, before, next);
      return { id: pid, number: p.number, totalPt: total };
    });
  });

  /** Purchase return: stock out at the current average; the supplier owes us (or refunds cash). */
  const ReturnIn = z.object({
    id: z.uuid(), supplierId: z.uuid(), purchaseDate: z.iso.date(), refund: z.enum(["credit", "cash"]), reason: z.string().trim().min(3).max(300),
    lines: z.array(z.object({ variantId: z.uuid(), qtyMilli: qtyIn.positive(), unitCostPt: ptIn.nonnegative() })).min(1).max(200),
  });
  app.post("/purchase-returns", { preHandler: manage }, async (req, reply) => {
    const r = ReturnIn.parse(req.body);
    const actor = actorOf(req);
    const res = await once(db, actor, purchases, r.id, async (tx) => {
      const number = await nextNumber(tx, "purchase_return");
      const total = r.lines.reduce((a, l) => a + lineValuePt(l.qtyMilli, l.unitCostPt), 0);
      if (!Number.isSafeInteger(total)) throw new AppError(422, "total_too_big", LIMIT_MSG.invoiceTotal);
      await tx.insert(purchases).values({ id: r.id, number, kind: "return", supplierId: r.supplierId, purchaseDate: r.purchaseDate, payment: r.refund === "cash" ? "paid" : "credit", totalPt: total, supplierRef: r.reason, createdBy: actor.id });
      for (const l of r.lines) {
        const [lvl] = await tx.select().from(stockLevels).where(eq(stockLevels.variantId, l.variantId));
        if ((lvl?.qtyMilli ?? 0) < l.qtyMilli) throw new AppError(422, "not_enough_stock", "الكمية المرتجعة أكبر من الموجود في المخزن.");
        await tx.insert(purchaseLines).values({ id: uuidv7(), purchaseId: r.id, variantId: l.variantId, qtyMilli: l.qtyMilli, unitCostPt: l.unitCostPt });
        await move(tx, actor, { variantId: l.variantId, qtyMilli: -l.qtyMilli, kind: "purchase_return", refType: "purchase", refId: r.id, reason: r.reason });
      }
      await tx.insert(supplierLedger).values({ id: uuidv7(), supplierId: r.supplierId, amountPt: -total, kind: "purchase_return", refType: "purchase", refId: r.id, createdBy: actor.id });
      if (r.refund === "cash") {
        await tx.insert(supplierLedger).values({ id: uuidv7(), supplierId: r.supplierId, amountPt: total, kind: "refund_received", refType: "purchase", refId: r.id, createdBy: actor.id });
        await insertCash(tx, { id: uuidv7(), amountPt: total, kind: "supplier_refund", refType: "purchase", refId: r.id, createdBy: actor.id });
      }
      await audit(tx, actor, "purchaseReturn.create", "purchase", r.id, null, { number, totalPt: total, reason: r.reason });
      return { id: r.id, number, totalPt: total };
    }, stored);
    reply.status(res.repeat ? 200 : 201);
    return res.body;
  });

  app.get("/purchases", { preHandler: manage }, async (req) => {
    const { supplierId } = z.object({ supplierId: z.uuid().optional() }).parse(req.query);
    return db.select().from(purchases).where(supplierId ? eq(purchases.supplierId, supplierId) : undefined).orderBy(sql`${purchases.purchaseDate} desc, ${purchases.number} desc`).limit(300);
  });
}
