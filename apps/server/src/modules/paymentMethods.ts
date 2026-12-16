/**
 * One check for a picked payment method (H4), used by every money route: expenses, staff entries, supplier payments
 * and usual methods, customer debt payments, statement and direct-sale payments, and sales-return refunds. The error
 * codes are the ones those routes always sent; each screen keeps its own «bad_method» text.
 */
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { paymentMethods } from "../db/schema";
import { AppError } from "../errors";
import { checkReceiver } from "./confirm";

export type Method = typeof paymentMethods.$inferSelect;

export type MethodRule = {
  /** آجل may be picked (statement payments, refunds). Otherwise only a method that moves real money. */
  credit?: boolean;
  /** The money passes through the shop drawer: only a cash method. */
  drawer?: boolean;
  /**
   * The reference typed with the payment. Give this key (even undefined) only on a route whose body carries a
   * reference: a method that needs one is then refused without it. Expenses, staff entries and refunds have none.
   */
  reference?: string | null;
  /** The staff member who received an InstaPay or transfer: only on such a method, and only a real receiver. */
  receiverId?: string;
  /** This screen's «bad_method» text. */
  badMessage?: string;
};

/** Throws the standard error when `m` (undefined = not found) breaks the rule; returns it otherwise. */
export async function checkMethod(tx: Db, m: Method | undefined, rule: MethodRule): Promise<Method> {
  if (!m || !m.active || (m.isCredit && !rule.credit)) throw new AppError(422, "bad_method", rule.badMessage ?? "طريقة الدفع دي مش متاحة.");
  if (rule.drawer && !m.isCash) throw new AppError(422, "not_cash", `${m.label} مش بيعدّي على خزنة المحل. اختار «من برا الخزنة» أو كاش.`);
  if ("reference" in rule && m.needsReference && !rule.reference) throw new AppError(422, "reference_required", `اكتب رقم المرجع لدفعة ${m.label}.`);
  if (rule.receiverId) {
    if (m.isCash || m.isCredit) throw new AppError(422, "bad_receiver", "المستلم بيتحدد لدفعة إنستاباي أو تحويل بس.");
    await checkReceiver(tx, rule.receiverId);
  }
  return m;
}

/** Loads the method by id and checks it (checkMethod). */
export async function resolveMethod(tx: Db, id: string, rule: MethodRule): Promise<Method> {
  const [m] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, id));
  return checkMethod(tx, m, rule);
}
