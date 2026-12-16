/**
 * Money module: customer statement (بيان عميل) finalize, admin edit (with revision), cancel.
 * Totals always come from @jc/core computeTotals over the saved lines. Every effect is a ledger row:
 * stock movements, customer ledger (+ owes / − paid), cash movements for cash payments.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { amountInWords, cairoDay, can, CATEGORIES, computeTotals, deniedMessage, LIMIT_MSG, savedVatBp, totalsInRange, uuidv7, type Category, type Discount, type Totals, type VatRates } from "@jc/core";
import { audit, type Actor } from "../audit";
import type { Db } from "../db/client";
import {
  customerLedger, docLines, items, itemVariants, paymentMethods, payments, salesReturnLines, salesReturns, statementRevisions, statements, workOrders,
} from "../db/schema";
import { getSetting } from "./settings";
import { statementHidden } from "./prices";
import { AppError, notFound } from "../errors";
import { nextNumber } from "./numbering";
import { guardOverIssue, lineCategory, lockLevel, mainWarehouseId, move } from "./stock";
import { repeatOf } from "./repeat";
import { bpIn, int, ptIn, qtyIn } from "../http";
import { requireReport } from "./condition";
import { askPaymentConfirm, checkReceiver, confirmationsFor, stopPaymentConfirms } from "./confirm";
import { insertCash } from "./cash";

const DiscountIn = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("amount"), valuePt: ptIn.nonnegative() }),
  z.object({ mode: z.literal("percent"), valueBp: bpIn }),
]);
const DiscountsIn = z.partialRecord(z.enum(CATEGORIES), DiscountIn);
export const PaymentIn = z.object({
  methodId: z.string().min(1), amountPt: ptIn.positive(), reference: z.string().trim().max(64).optional(),
  /** InstaPay to a staff member: who received it (they are asked to confirm). */
  receiverId: z.uuid().optional(),
});

export const FinalizeIn = z.object({
  id: z.uuid(),
  workOrderId: z.uuid(),
  discounts: DiscountsIn.default({}),
  payments: z.array(PaymentIn).max(10),
  notDone: z.string().max(2000).optional(),
  exitAt: z.iso.datetime().optional(),
  taxExempt: z.boolean().default(false),
});
const LineEdit = z.object({
  id: z.uuid().optional(),
  variantId: z.uuid().optional(),
  qtyMilli: qtyIn.positive().optional(),
  unitPricePt: ptIn.nonnegative().optional(),
  remove: z.boolean().optional(),
});
export const EditIn = z.object({
  expectedVersion: int.positive(),
  reason: z.string().trim().min(3, "اكتب سبب التعديل.").max(500),
  discounts: DiscountsIn.optional(),
  notDone: z.string().max(2000).optional(),
  lines: z.array(LineEdit).max(200).optional(),
  payments: z.array(PaymentIn).max(10).optional(),
});
/** reopen: the job goes back to «جاهز للتسليم» with copies of the lines, to fix and invoice again; the parts stay on it. */
export const CancelIn = z.object({ reason: z.string().trim().min(3, "اكتب سبب الإلغاء.").max(500), expectedVersion: int.positive().optional(), reopen: z.boolean().optional() });

/** vatBp: the rates to use (null = no VAT); left out = the current VAT setting. The rates used are kept in the totals. */
export async function totalsFor(tx: Db, statementLines: { category: Category; qtyMilli: number; unitPricePt: number }[], discounts: Partial<Record<Category, Discount>>, taxExempt: boolean, saved: Partial<Record<Category, Discount>> = {}, vatBp?: VatRates | null) {
  const enabled = await getSetting<Category[]>(tx, "discounts.categories");
  for (const c of Object.keys(discounts) as Category[]) {
    // A discount already on the saved statement stays editable after its category is switched off in Settings.
    if (!enabled.includes(c) && JSON.stringify(discounts[c]) !== JSON.stringify(saved[c])) throw new AppError(422, "discount_disabled", "هذا النوع من الخصم غير مفعّل في الإعدادات.");
  }
  if (vatBp === undefined) {
    const vat = await getSetting<{ enabled: boolean; rateBp: VatRates }>(tx, "vat");
    vatBp = vat.enabled ? vat.rateBp : null;
  }
  const computed = computeTotals({ lines: statementLines, discounts, vatBp: vatBp ?? undefined, taxExempt });
  if (!totalsInRange(computed)) throw new AppError(422, "total_too_big", LIMIT_MSG.statementTotal);
  const totals: Totals = { ...computed, vatBp };
  // A discount bigger than its own section is a typo (an extra zero), never a real discount.
  for (const c of Object.keys(discounts) as Category[]) {
    const d = discounts[c];
    if (d?.mode === "amount" && d.valuePt > totals.gross[c]) throw new AppError(422, "discount_too_big", `خصم ${CATEGORY_LABEL[c] ?? c} (${fmt(d.valuePt)}) أكبر من إجماليها (${fmt(totals.gross[c])}).`, { category: c, grossPt: totals.gross[c] });
  }
  return totals;
}

const CATEGORY_LABEL: Partial<Record<Category, string>> = { labor: "المصنعيات", part: "قطع الغيار", oil: "الزيوت", material: "الخامات", paint: "الدهان", service: "الخدمات" };
const fmt = (pt: number) => (pt / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });

export async function validatePayments(tx: Db, list: z.infer<typeof PaymentIn>[], duePt: number) {
  const methods = await tx.select().from(paymentMethods);
  for (const p of list) {
    const m = methods.find((x) => x.id === p.methodId);
    if (!m || !m.active) throw new AppError(422, "bad_method", "طريقة الدفع غير موجودة أو غير مفعّلة.");
    if (m.needsReference && !p.reference) throw new AppError(422, "reference_required", `اكتب رقم المرجع لدفعة ${m.label}.`);
    if (p.receiverId && (m.isCash || m.isCredit)) throw new AppError(422, "bad_receiver", "المستلم بيتحدد لدفعة إنستاباي أو تحويل بس.");
    if (p.receiverId) await checkReceiver(tx, p.receiverId);
  }
  const sum = list.reduce((a, p) => a + p.amountPt, 0);
  if (sum !== duePt) throw new AppError(422, "payments_mismatch", `مجموع الدفعات (${fmt(sum)}) لا يساوي المطلوب (${fmt(duePt)}).`, { sumPt: sum, duePt });
  return methods;
}

/** Record payments of a statement: payment rows, cash for cash methods, ledger credit for non-credit methods. */
export async function recordPayments(tx: Db, actor: Actor, st: { id: string; customerId: string }, list: z.infer<typeof PaymentIn>[], methods: (typeof paymentMethods.$inferSelect)[], kind: "statement" | "refund") {
  for (const p of list) {
    const m = methods.find((x) => x.id === p.methodId)!;
    const amount = kind === "refund" ? -p.amountPt : p.amountPt;
    const id = uuidv7();
    await tx.insert(payments).values({ id, statementId: st.id, customerId: st.customerId, methodId: m.id, amountPt: amount, reference: p.reference ?? null, kind, paidAt: new Date(), createdBy: actor.id, deviceId: actor.deviceId ?? null });
    if (m.isCash) await insertCash(tx, { id: uuidv7(), amountPt: amount, kind: kind === "refund" ? "refund" : "statement_payment", refType: "payment", refId: id, createdBy: actor.id, deviceId: actor.deviceId ?? null });
    // Credit (آجل) leaves the amount on the customer's balance; every other method pays it off.
    if (!m.isCredit) await tx.insert(customerLedger).values({ id: uuidv7(), customerId: st.customerId, amountPt: -amount, kind: kind === "refund" ? "refund" : "payment", refType: "payment", refId: id, createdBy: actor.id });
    if (kind === "statement" && p.receiverId) await askPaymentConfirm(tx, actor, { paymentId: id, receiverId: p.receiverId, amountPt: amount, methodLabel: m.label, statementId: st.id, customerId: st.customerId });
  }
}

/** Net paid per method for a statement (payments minus refunds), only the methods still holding money: the revision record. */
async function netPayments(tx: Db, statementId: string) {
  const rows = await tx.select({ methodId: payments.methodId, net: sql<string>`sum(${payments.amountPt})` }).from(payments).where(eq(payments.statementId, statementId)).groupBy(payments.methodId);
  return rows.map((r) => ({ methodId: r.methodId, amountPt: Number(r.net) })).filter((r) => r.amountPt > 0);
}

/** Signed net per method of every payment row on a statement: payments, refunds, and the refunds of its sales returns. */
async function methodNets(tx: Db, statementId: string) {
  const rows = await tx.select({ methodId: payments.methodId, net: sql<string>`sum(${payments.amountPt})` }).from(payments).where(eq(payments.statementId, statementId)).groupBy(payments.methodId);
  return rows.map((r) => ({ methodId: r.methodId, amountPt: Number(r.net) }));
}

/**
 * The refunds that undo what is still paid on a statement: the signed total of all its payment rows, taken back method by
 * method, credit (آجل) first since no money moved there, never more than a method holds. A sales return already refunded
 * (on any method) is in that total, so it is never paid back a second time.
 */
async function undoPaid(tx: Db, statementId: string, methods: (typeof paymentMethods.$inferSelect)[]) {
  const nets = await methodNets(tx, statementId);
  let left = nets.reduce((a, n) => a + n.amountPt, 0);
  const credit = (id: string) => (methods.find((m) => m.id === id)?.isCredit ? 1 : 0);
  const out: { methodId: string; amountPt: number }[] = [];
  for (const n of nets.filter((x) => x.amountPt > 0).sort((a, b) => credit(b.methodId) - credit(a.methodId))) {
    if (left <= 0) break;
    const amountPt = Math.min(n.amountPt, left);
    out.push({ methodId: n.methodId, amountPt });
    left -= amountPt;
  }
  return out;
}

/** Sales returns on a statement: quantity returned per line (and its category), their total, and how much of it went back through a payment method (not credit). */
export async function returnsOf(tx: Db, statementId: string) {
  const lines = await tx.select({ lineId: salesReturnLines.lineId, category: docLines.category, q: sql<string>`sum(${salesReturnLines.qtyMilli})` }).from(salesReturnLines)
    .innerJoin(salesReturns, eq(salesReturns.id, salesReturnLines.returnId)).innerJoin(docLines, eq(docLines.id, salesReturnLines.lineId))
    .where(eq(salesReturns.statementId, statementId)).groupBy(salesReturnLines.lineId, docLines.category);
  const heads = await tx.select({ totalPt: salesReturns.totalPt, isCredit: paymentMethods.isCredit }).from(salesReturns)
    .innerJoin(paymentMethods, eq(paymentMethods.id, salesReturns.refundMethodId)).where(eq(salesReturns.statementId, statementId));
  return {
    qty: new Map(lines.map((l) => [l.lineId, Number(l.q)])),
    categories: new Set(lines.map((l) => l.category)),
    totalPt: heads.reduce((a, h) => a + h.totalPt, 0),
    paidBackPt: heads.filter((h) => !h.isCredit).reduce((a, h) => a + h.totalPt, 0),
  };
}

async function snapshot(tx: Db, statementId: string) {
  const [st] = await tx.select().from(statements).where(eq(statements.id, statementId));
  const lines = await tx.select({ id: docLines.id, name: docLines.name, category: docLines.category, qtyMilli: docLines.qtyMilli, unitPricePt: docLines.unitPricePt, archivedAt: docLines.archivedAt })
    .from(docLines).where(eq(docLines.statementId, statementId));
  return {
    amountDuePt: st.amountDuePt, discounts: st.discounts, notDone: st.notDone, status: st.status, version: st.version,
    lines: lines.filter((l) => !l.archivedAt).map(({ archivedAt: _, ...l }) => l),
    payments: await netPayments(tx, statementId),
  };
}

const activeLines = (tx: Db, statementId: string) => tx.select().from(docLines).where(and(eq(docLines.statementId, statementId), isNull(docLines.archivedAt)));

export async function finalizeStatement(db: Db, actor: Actor, raw: unknown) {
  const input = FinalizeIn.parse(raw);
  if (!can(actor, "statement.create")) throw new AppError(403, "forbidden", deniedMessage("statement.create"));
  return db.transaction(async (tx) => {
    const [wo] = await tx.select().from(workOrders).where(eq(workOrders.id, input.workOrderId)).for("update");
    if (!wo) throw notFound("أمر الشغل");
    // A repeat of the same invoice id (double tap, lost answer) gets the saved invoice back, not an error.
    const prev = await repeatOf(tx, statements, input.id, actor);
    if (prev) { actor.audited = true; return { id: prev.id, number: prev.number, totals: prev.totals as ReturnType<typeof computeTotals>, amountInWords: amountInWords(prev.amountDuePt) }; }
    const [existing] = await tx.select({ id: statements.id, number: statements.number }).from(statements).where(and(eq(statements.workOrderId, wo.id), eq(statements.status, "final")));
    if (existing || wo.status === "delivered" || wo.status === "closed" || wo.status === "cancelled")
      throw new AppError(409, "already_invoiced", existing ? `تم تحويل أمر الشغل إلى البيان رقم ${existing.number} من قبل.` : "أمر الشغل مقفول.");
    const lines = await tx.select().from(docLines).where(and(eq(docLines.workOrderId, wo.id), isNull(docLines.archivedAt)));
    if (!lines.length) throw new AppError(422, "no_lines", "لا يمكن حفظ بيان بدون بنود.");
    await requireReport(tx as unknown as Db, wo);

    const totals = await totalsFor(tx, lines, input.discounts, input.taxExempt);
    const methods = await validatePayments(tx, input.payments, totals.amountDuePt);
    const number = await nextNumber(tx, "statement");
    const exitAt = input.exitAt ? new Date(input.exitAt) : new Date();
    const cairoDate = cairoDay(exitAt);

    await tx.insert(statements).values({
      id: input.id, number, workOrderId: wo.id, customerId: wo.customerId, vehicleId: wo.vehicleId, statementDate: cairoDate, exitAt,
      discounts: input.discounts, taxExempt: input.taxExempt, totals, amountDuePt: totals.amountDuePt, notDone: input.notDone ?? null,
      createdBy: actor.id, deviceId: actor.deviceId ?? null,
    });
    await tx.update(docLines).set({ statementId: input.id, updatedAt: new Date() }).where(and(eq(docLines.workOrderId, wo.id), isNull(docLines.archivedAt)));
    if (totals.amountDuePt) await tx.insert(customerLedger).values({ id: uuidv7(), customerId: wo.customerId, amountPt: totals.amountDuePt, kind: "statement", refType: "statement", refId: input.id, createdBy: actor.id });
    await recordPayments(tx, actor, { id: input.id, customerId: wo.customerId }, input.payments, methods, "statement");
    await tx.update(workOrders).set({ status: "delivered", updatedAt: new Date() }).where(eq(workOrders.id, wo.id));
    await audit(tx, actor, "statement.create", "statement", input.id, null, { number, amountDuePt: totals.amountDuePt, payments: input.payments });
    return { id: input.id, number, totals, amountInWords: amountInWords(totals.amountDuePt) };
  });
}

/** Taking qtyMilli more of a variant off the main shelf for a statement: checked and audited like a work-order issue. */
async function guardShelf(tx: Db, actor: Actor, variantId: string, qtyMilli: number, reason: string, statementId: string) {
  const lvl = await lockLevel(tx, variantId, await mainWarehouseId(tx));
  await guardOverIssue(tx, actor, { variantId, availableMilli: lvl.qtyMilli, qtyMilli, reason, statementId });
}

const BYTE_LOCKED = "هذا بيان قديم من بايت للأرشيف فقط، ولا يُعدّل أو يُلغى.";

export async function editStatement(db: Db, actor: Actor, statementId: string, raw: unknown) {
  // Checked again here (the route checks first): saved statements are locked for engineers.
  if (!can(actor, "statement.editSaved")) throw new AppError(403, "forbidden", deniedMessage("statement.editSaved"));
  const input = EditIn.parse(raw);
  return db.transaction(async (tx) => {
    const [st] = await tx.select().from(statements).where(eq(statements.id, statementId)).for("update");
    if (!st) throw notFound("البيان");
    if (st.kind === "byte") throw new AppError(409, "byte_statement", BYTE_LOCKED);
    if (st.status === "cancelled") throw new AppError(409, "cancelled", "البيان ملغي ولا يمكن تعديله.");
    if (st.version !== input.expectedVersion) throw new AppError(409, "version_conflict", "عدّل شخص آخر هذا البيان. حدّث الصفحة وأعد التعديل.", { currentVersion: st.version });
    const before = await snapshot(tx, st.id);
    const ref = { refType: "statement", refId: st.id, reason: input.reason };
    // Returned units are settled by their return: the line keeps them, its price and its discount stay as they were.
    const ret = await returnsOf(tx, st.id);

    // Lines: changes, removals, additions, each with its compensating stock movement.
    for (const le of input.lines ?? []) {
      if (le.id) {
        const [line] = await tx.select().from(docLines).where(and(eq(docLines.id, le.id), eq(docLines.statementId, st.id), isNull(docLines.archivedAt)));
        if (!line) throw notFound("بند البيان");
        const returned = ret.qty.get(line.id) ?? 0;
        if (returned && le.remove) throw new AppError(422, "returned_line", `«${line.name}» عليه مرتجع، مينفعش يتشال من البيان.`);
        if (returned && le.qtyMilli !== undefined && le.qtyMilli < returned) throw new AppError(422, "below_returned", `كمية «${line.name}» مينفعش تبقى أقل من اللي اترجع منها.`, { returnedMilli: returned });
        if (returned && le.unitPricePt !== undefined && le.unitPricePt !== line.unitPricePt) throw new AppError(422, "returned_line", `«${line.name}» عليه مرتجع، مينفعش يتغير سعره.`);
        if (le.remove) {
          if (line.stockQtyMilli && line.variantId) await move(tx, actor, { variantId: line.variantId, qtyMilli: line.stockQtyMilli, kind: "statement_edit", ...ref });
          await tx.update(docLines).set({ archivedAt: new Date(), stockQtyMilli: 0, updatedAt: new Date() }).where(eq(docLines.id, line.id));
          continue;
        }
        // The customer brought the part: only its labor is billed, so its price stays 0.
        if (line.customerSupplied && le.unitPricePt) throw new AppError(422, "customer_part_price", "قطعة العميل سعرها صفر دايمًا. الشغل عليها بيتحسب في المصنعية.");
        const qty = le.qtyMilli ?? line.qtyMilli;
        // More of a stocked part leaves the shelf: the over-issue rule (D-42), with the edit's reason.
        if (line.stockQtyMilli && line.variantId && qty > line.stockQtyMilli) await guardShelf(tx, actor, line.variantId, qty - line.stockQtyMilli, input.reason, st.id);
        if (line.stockQtyMilli && line.variantId && qty !== line.stockQtyMilli)
          await move(tx, actor, { variantId: line.variantId, qtyMilli: line.stockQtyMilli - qty, kind: "statement_edit", ...ref });
        await tx.update(docLines).set({ qtyMilli: qty, unitPricePt: le.unitPricePt ?? line.unitPricePt, stockQtyMilli: line.stockQtyMilli ? qty : 0, updatedAt: new Date() }).where(eq(docLines.id, line.id));
      } else {
        if (!le.variantId || !le.qtyMilli) throw new AppError(422, "bad_line", "البند الجديد يحتاج صنفًا وكمية.");
        const [v] = await tx.select().from(itemVariants).where(eq(itemVariants.id, le.variantId));
        if (!v || v.archivedAt || !v.active) throw notFound("الصنف");
        const [it] = await tx.select().from(items).where(eq(items.id, v.itemId));
        if (it.trackStock) await guardShelf(tx, actor, v.id, le.qtyMilli, input.reason, st.id);
        const id = uuidv7();
        await tx.insert(docLines).values({
          id, workOrderId: st.workOrderId, statementId: st.id, category: lineCategory(it), itemId: it.id, variantId: v.id, code: it.code, name: it.nameAr,
          grade: v.grade, unit: it.unit, qtyMilli: le.qtyMilli, unitPricePt: le.unitPricePt ?? v.sellPricePt, stockQtyMilli: it.trackStock ? le.qtyMilli : 0, createdBy: actor.id,
        });
        if (it.trackStock) await move(tx, actor, { variantId: v.id, qtyMilli: -le.qtyMilli, kind: "statement_edit", ...ref });
      }
    }

    const discounts = (input.discounts ?? st.discounts) as Partial<Record<Category, Discount>>;
    const savedDiscounts = st.discounts as Partial<Record<Category, Discount>>;
    for (const c of ret.categories) {
      if (JSON.stringify(discounts[c] ?? null) !== JSON.stringify(savedDiscounts[c] ?? null)) throw new AppError(422, "returned_discount", `فيه مرتجع من ${CATEGORY_LABEL[c] ?? c} على البيان ده، مينفعش يتغير خصمها.`);
    }
    // The VAT the statement was saved with, not today's setting.
    const totals = await totalsFor(tx, await activeLines(tx, st.id), discounts, st.taxExempt, savedDiscounts, savedVatBp(st.totals as Totals));
    const methods = await tx.select().from(paymentMethods);
    // What is still to be paid: the new amount less the returns already paid back through a method (they are refund rows here).
    const owedPt = totals.amountDuePt - ret.paidBackPt;

    if (input.payments) {
      await validatePayments(tx, input.payments, owedPt);
      // Simplest audit trail: refund what is still paid, then record the new split.
      await recordPayments(tx, actor, st, await undoPaid(tx, st.id, methods), methods, "refund");
      await recordPayments(tx, actor, st, input.payments, methods, "statement");
    } else {
      const paid = (await methodNets(tx, st.id)).reduce((a, p) => a + p.amountPt, 0);
      if (paid !== owedPt) throw new AppError(422, "payments_mismatch", `المطلوب أصبح ${fmt(owedPt)}. عدّل الدفعات ليساوي مجموعها المطلوب الجديد.`, { duePt: owedPt, paidPt: paid });
    }
    const delta = totals.amountDuePt - st.amountDuePt;
    if (delta) await tx.insert(customerLedger).values({ id: uuidv7(), customerId: st.customerId, amountPt: delta, kind: "statement_edit", refType: "statement", refId: st.id, createdBy: actor.id });

    const version = st.version + 1;
    await tx.update(statements).set({ discounts, totals, amountDuePt: totals.amountDuePt, notDone: input.notDone ?? st.notDone, version, updatedAt: new Date() }).where(eq(statements.id, st.id));
    const after = await snapshot(tx, st.id);
    await tx.insert(statementRevisions).values({ id: uuidv7(), statementId: st.id, revNo: version, reason: input.reason, before, after, createdBy: actor.id, deviceId: actor.deviceId ?? null });
    await audit(tx, actor, "statement.edit", "statement", st.id, before, { ...after, reason: input.reason });
    return { id: st.id, number: st.number, version, totals, amountInWords: amountInWords(totals.amountDuePt) };
  });
}

/* ---------- Cancel (Admin, with reason): nothing is deleted ---------- */
export async function cancelStatement(db: Db, actor: Actor, statementId: string, raw: unknown) {
  if (!can(actor, "statement.cancel")) throw new AppError(403, "forbidden", deniedMessage("statement.cancel"));
  const input = CancelIn.parse(raw);
  return db.transaction(async (tx) => {
    const [st] = await tx.select().from(statements).where(eq(statements.id, statementId)).for("update");
    if (!st) throw notFound("البيان");
    if (st.kind === "byte") throw new AppError(409, "byte_statement", BYTE_LOCKED);
    if (st.status === "cancelled") throw new AppError(409, "cancelled", "البيان ملغي من قبل.");
    if (input.expectedVersion && st.version !== input.expectedVersion) throw new AppError(409, "version_conflict", "عدّل شخص آخر هذا البيان. حدّث الصفحة وأعد المحاولة.");
    const before = await snapshot(tx, st.id);
    const ref = { refType: "statement", refId: st.id, reason: input.reason };
    const reopen = !!input.reopen && !!st.workOrderId;
    // Units already returned (sales return) are back on the shelf and paid back: only the rest is undone here.
    const ret = await returnsOf(tx, st.id);
    const [wo] = reopen ? await tx.select({ warehouseId: workOrders.warehouseId }).from(workOrders).where(eq(workOrders.id, st.workOrderId!)) : [];
    for (const l of await activeLines(tx, st.id)) {
      const returned = ret.qty.get(l.id) ?? 0;
      const out = l.stockQtyMilli && l.variantId ? Math.max(0, l.stockQtyMilli - returned) : 0;
      if (reopen) {
        // The cancelled invoice keeps its own line (through statementId) but lets go of the job, so the job shows only the copies.
        await tx.update(docLines).set({ workOrderId: null, stockQtyMilli: 0, updatedAt: new Date() }).where(eq(docLines.id, l.id));
        if (l.qtyMilli - returned <= 0) continue; // all of it came back: nothing goes back to the job
        // The rest goes back to the job as a copy; its parts stay in the car. They move from the old line to the copy
        // (back, then out again), so the cost of the parts follows them to the next invoice.
        const { id: _id, statementId: _st, createdAt: _c, updatedAt: _u, serverSeq: _s, ...rest } = l;
        const id = uuidv7();
        await tx.insert(docLines).values({ ...rest, id, qtyMilli: l.qtyMilli - returned, stockQtyMilli: out, workOrderId: st.workOrderId, statementId: null, createdBy: actor.id, deviceId: actor.deviceId ?? null });
        if (out) {
          const leg = { variantId: l.variantId!, warehouseId: wo?.warehouseId ?? undefined, refType: "doc_line", reason: input.reason };
          await move(tx, actor, { ...leg, qtyMilli: out, kind: "issue_return", refId: l.id });
          await move(tx, actor, { ...leg, qtyMilli: -out, kind: "issue_out", refId: id });
        }
        continue;
      }
      // Issued parts return to stock (D-25).
      if (l.stockQtyMilli && l.variantId) {
        if (out) await move(tx, actor, { variantId: l.variantId, qtyMilli: out, kind: "statement_cancel", ...ref });
        await tx.update(docLines).set({ stockQtyMilli: 0, updatedAt: new Date() }).where(eq(docLines.id, l.id));
      }
    }
    // What is still paid is refunded (cash leaves the drawer), then the statement's debt, less its returns, is reversed.
    const methods = await tx.select().from(paymentMethods);
    await recordPayments(tx, actor, st, await undoPaid(tx, st.id, methods), methods, "refund");
    await stopPaymentConfirms(tx, st.id);
    const owedPt = st.amountDuePt - ret.totalPt;
    if (owedPt) await tx.insert(customerLedger).values({ id: uuidv7(), customerId: st.customerId, amountPt: -owedPt, kind: "statement_cancel", refType: "statement", refId: st.id, createdBy: actor.id });
    await tx.update(statements).set({ status: "cancelled", cancelReason: input.reason, cancelledAt: new Date(), version: st.version + 1, updatedAt: new Date() }).where(eq(statements.id, st.id));
    if (reopen) await tx.update(workOrders).set({ status: "ready", updatedAt: new Date() }).where(eq(workOrders.id, st.workOrderId!));
    await audit(tx, actor, "statement.cancel", "statement", st.id, before, { reason: input.reason, reopen });
    return { id: st.id, number: st.number, status: "cancelled" as const, reopenedWorkOrderId: reopen ? st.workOrderId : null };
  });
}

export async function getStatement(db: Db, actor: Actor, statementId: string) {
  const [st] = await db.select().from(statements).where(eq(statements.id, statementId));
  if (!st) throw notFound("البيان");
  const lines = await activeLines(db, st.id);
  const rows = await db.select().from(payments).where(eq(payments.statementId, st.id));
  const conf = await confirmationsFor(db, rows.map((p) => p.id));
  const pays = rows.map((p) => ({ ...p, confirm: conf.get(p.id) ?? null }));
  const base = { ...st, amountInWords: amountInWords(st.amountDuePt), locked: !can(actor, "statement.editSaved"), lines: lines.map(({ stockQtyMilli: _s, ...l }) => l), payments: pays };
  if (!(await statementHidden(db, actor, st.id))) return base;
  // Old prices (phase L) and price-blind users: names, quantities, dates and numbers stay; every amount goes, and so does
  // the payment's reference (an InstaPay or transfer number).
  return {
    ...base, totals: null, discounts: {}, amountDuePt: null, amountInWords: null, pricesHidden: true as const,
    lines: base.lines.map((l) => ({ ...l, unitPricePt: null })), payments: pays.map((p) => ({ ...p, amountPt: null, reference: null })),
  };
}

