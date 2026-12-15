/**
 * The biggest numbers a user may type or send (owner's decision, S1). They apply to inputs only: totals, ledgers and
 * balances summed from many rows have no cap, and reading a stored row never fails. The server and every form use these.
 */
import { toBp, toMilli, toPt } from "./money";

export const MAX_QTY_MILLI = 100_000_000; // 100,000 units on one line
export const MAX_PT = 1_000_000_000;      // 10,000,000 EGP for any price or amount typed in
export const MAX_BP = 10_000;             // 100 % for a percent discount

export const LIMIT_MSG = {
  qty: "الكمية كبيرة جدًا. أقصى كمية 100,000.",
  pt: "المبلغ كبير جدًا. أقصى مبلغ 10,000,000 جنيه.",
  bp: "النسبة لازم تكون من 0 لـ 100%.",
  statementTotal: "إجمالي البيان أكبر من المسموح.",
  invoiceTotal: "إجمالي الفاتورة أكبر من المسموح.",
} as const;

const bad = "الرقم غير صحيح.";
/** Field errors for a form: null when the value is allowed. */
export const qtyError = (milli: number) => (!Number.isFinite(milli) ? bad : Math.abs(milli) > MAX_QTY_MILLI ? LIMIT_MSG.qty : null);
export const ptError = (pt: number) => (!Number.isFinite(pt) ? bad : Math.abs(pt) > MAX_PT ? LIMIT_MSG.pt : null);
export const bpError = (bp: number) => (!Number.isFinite(bp) ? bad : bp < 0 || bp > MAX_BP ? LIMIT_MSG.bp : null);

/** The same checks straight on what a box holds; an empty box is no error (the form asks for required fields itself). */
export const ptFieldError = (text: string) => (text.trim() ? ptError(toPt(text)) : null);
export const qtyFieldError = (text: string) => (text.trim() ? qtyError(toMilli(text)) : null);
export const bpFieldError = (text: string) => (text.trim() ? bpError(toBp(text)) : null);
