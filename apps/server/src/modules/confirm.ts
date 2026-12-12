/**
 * InstaPay receivers: a customer pays to a staff member's own InstaPay. Whoever records the payment picks that person
 * (their number becomes the reference) and the person is asked, by an alert that repeats on their phone, whether the
 * money arrived. «موصلتش» alerts the one who recorded it and the owners. The books do not wait for the answer: the payment
 * counts on its day as before; the answer is a check, shown beside the payment.
 */
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { uuidv7 } from "@jc/core";
import { audit, type Actor } from "../audit";
import { actorOf } from "../auth/auth";
import type { Db } from "../db/client";
import { customers, payments, pings, statements, users } from "../db/schema";
import { AppError, notFound } from "../errors";
import { Id } from "../http";

export type ConfirmState = "pending" | "confirmed" | "denied" | "unanswered";
const money = (pt: number) => (pt / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
const EVERY_MIN = 5, MAX_SENDS = 12; // an hour of reminders

/** A receiver picked on a payment must be an active person who receives InstaPay. */
export async function checkReceiver(tx: Db, receiverId: string) {
  const [u] = await tx.select({ id: users.id, number: users.instapayNumber, active: users.active }).from(users).where(and(eq(users.id, receiverId), isNull(users.archivedAt)));
  if (!u || !u.active || !u.number) throw new AppError(422, "bad_receiver", "الشخص ده مش من اللي بيستقبلوا إنستاباي.");
  return u;
}

/** Ask the receiver whether this payment reached them (sent by the pings timer within seconds). Picking yourself is an answer. */
export async function askPaymentConfirm(tx: Db, actor: Actor, o: { paymentId: string; receiverId: string; amountPt: number; methodLabel: string; statementId: string | null; customerId: string }) {
  const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, o.customerId));
  const st = o.statementId ? (await tx.select({ number: statements.number }).from(statements).where(eq(statements.id, o.statementId)))[0] : undefined;
  const what = st ? `فاتورة ${st.number}` : "تحصيل مديونية";
  const message = `وصلك ${money(o.amountPt)} ج.م على ${o.methodLabel}؟ ${what} · ${c?.name ?? ""}`.trim();
  // An edited invoice records its payments again: an answer already given for the same person and amount carries over.
  let carried: string | null = null;
  if (o.statementId) {
    const prev = await tx.select({ id: pings.id, answer: pings.answer, endedAt: pings.endedAt }).from(pings).innerJoin(payments, eq(payments.id, pings.refId))
      .where(and(eq(pings.kind, "payment_confirm"), eq(pings.toUserId, o.receiverId), eq(payments.statementId, o.statementId), eq(payments.amountPt, o.amountPt)))
      .orderBy(desc(pings.createdAt)).limit(1);
    if (prev[0]?.answer === "yes") carried = "yes";
    else if (prev[0] && !prev[0].endedAt) await tx.update(pings).set({ endedAt: new Date(), endReason: "stopped" }).where(eq(pings.id, prev[0].id));
  }
  const self = o.receiverId === actor.id;
  const answered = self || carried === "yes";
  await tx.insert(pings).values({
    id: uuidv7(), fromUserId: actor.id, toUserId: o.receiverId, kind: "payment_confirm", message, everyMin: EVERY_MIN, maxSends: MAX_SENDS,
    refId: o.paymentId, answer: answered ? "yes" : null, endedAt: answered ? new Date() : null, endReason: answered ? "acked" : null,
  });
}

/** A cancelled invoice: nobody needs to confirm its payments any more. */
export async function stopPaymentConfirms(tx: Db, statementId: string) {
  const ids = (await tx.select({ id: payments.id }).from(payments).where(eq(payments.statementId, statementId))).map((r) => r.id);
  if (ids.length) await tx.update(pings).set({ endedAt: new Date(), endReason: "stopped" }).where(and(eq(pings.kind, "payment_confirm"), inArray(pings.refId, ids), isNull(pings.endedAt)));
}

/** Per payment: who was asked and what they said. */
export async function confirmationsFor(db: Db, paymentIds: string[]) {
  if (!paymentIds.length) return new Map<string, { toUserId: string; toName: string; state: ConfirmState }>();
  const rows = await db.select({ refId: pings.refId, answer: pings.answer, endedAt: pings.endedAt, toUserId: pings.toUserId, toName: users.displayName }).from(pings).innerJoin(users, eq(users.id, pings.toUserId))
    .where(and(eq(pings.kind, "payment_confirm"), inArray(pings.refId, paymentIds))).orderBy(desc(pings.createdAt));
  const out = new Map<string, { toUserId: string; toName: string; state: ConfirmState }>();
  for (const r of rows) {
    if (!r.refId || out.has(r.refId)) continue;
    out.set(r.refId, { toUserId: r.toUserId, toName: r.toName, state: r.answer === "yes" ? "confirmed" : r.answer === "no" ? "denied" : r.endedAt ? "unanswered" : "pending" });
  }
  return out;
}

export function confirmRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  /** Who can be picked as the receiver of an InstaPay payment. */
  app.get("/payment-receivers", { preHandler: auth }, async () =>
    db.select({ id: users.id, name: users.displayName, number: users.instapayNumber }).from(users)
      .where(and(eq(users.active, true), isNull(users.archivedAt), isNotNull(users.instapayNumber))).orderBy(users.displayName));

  /** The receiver answers: yes (it arrived) or no (it did not; the recorder and the owners are told). */
  app.post("/pings/:id/answer", { preHandler: auth }, async (req) => {
    const { id } = Id.parse(req.params);
    const { answer } = z.object({ answer: z.enum(["yes", "no"]) }).parse(req.body);
    const me = actorOf(req);
    return db.transaction(async (tx) => {
      const [p] = await tx.select().from(pings).where(eq(pings.id, id)).for("update");
      if (!p || p.toUserId !== me.id || p.kind !== "payment_confirm") throw notFound("التنبيه");
      if (p.answer) return { ok: true, answer: p.answer };
      await tx.update(pings).set({ answer, endedAt: new Date(), endReason: "acked" }).where(eq(pings.id, id));
      await audit(tx as unknown as Db, me, answer === "yes" ? "payment.confirmed" : "payment.denied", "payment", p.refId ?? undefined, null, { message: p.message });
      if (answer === "no") {
        const [mine] = await tx.select({ name: users.displayName }).from(users).where(eq(users.id, me.id));
        const owners = (await tx.select({ id: users.id }).from(users).where(and(eq(users.isOwner, true), eq(users.active, true)))).map((u) => u.id);
        const tell = [...new Set([p.fromUserId, ...owners])].filter((u) => u !== me.id);
        const text = `${mine?.name ?? ""} قال إن الفلوس موصلتش: ${p.message.replace(/^وصلك /, "").replace(/؟/, "")}`;
        for (const to of tell) await tx.insert(pings).values({ id: uuidv7(), fromUserId: me.id, toUserId: to, kind: "custom", message: text.slice(0, 200), everyMin: EVERY_MIN, maxSends: 6 });
      }
      return { ok: true, answer };
    });
  });
}
