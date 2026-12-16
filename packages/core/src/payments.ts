/**
 * Net paid per method (H17): the one fold of a statement's payment rows (payments, refunds, sales-return refunds)
 * used by the server (statement revisions, statement and direct-sale lists, the status link) and the client (the
 * statement screen and its prints).
 */
export type PaymentRow = { methodId: string; amountPt: number; reference?: string | null; receiverId?: string | null };
export type MethodNet = { methodId: string; amountPt: number; reference: string | null; receiverId: string | null };

/** Payments minus refunds per method, only the methods still holding money, in first-seen order; the last reference and receiver given. */
export function netByMethod(rows: readonly PaymentRow[]): MethodNet[] {
  const m = new Map<string, MethodNet>();
  for (const p of rows) {
    const x = m.get(p.methodId) ?? { methodId: p.methodId, amountPt: 0, reference: null, receiverId: null };
    m.set(p.methodId, { methodId: p.methodId, amountPt: x.amountPt + p.amountPt, reference: p.reference ?? x.reference, receiverId: p.receiverId ?? x.receiverId });
  }
  return [...m.values()].filter((x) => x.amountPt > 0);
}

/** What was paid: the net of the methods still holding money (netByMethod), credit (آجل) left out. */
export const paidNetPt = (rows: readonly PaymentRow[], isCredit: (methodId: string) => boolean) =>
  netByMethod(rows).filter((x) => !isCredit(x.methodId)).reduce((a, x) => a + x.amountPt, 0);
