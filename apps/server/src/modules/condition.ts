/**
 * Vehicle condition report (تقرير حالة السيارة, 4c): one per work order. A new report starts from the checklist in
 * Settings (`condition.checklist`), every check «unchecked» until the engineer looks at it. The engineer writes the
 * diagnosis in his own words (summary), adds findings that are not on the checklist, and can attach a photo to any
 * finding. Recommendations become work-order lines only through Admin (free prices, D-61).
 */
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { and, asc, eq, ne, notInArray } from "drizzle-orm";
import { can, seesBillPrice, uuidv7 } from "@jc/core";
import { z } from "zod";
import { actorOf, requireAnyPerm, requirePerm } from "../auth/auth";
import { audit } from "../audit";
import { ptIn } from "../http";
import type { Db } from "../db/client";
import { conditionItems, conditionReports, docLines, users, workOrders } from "../db/schema";
import { getSetting } from "./settings";
import { AppError } from "../errors";

const Item = z.object({
  id: z.uuid().optional(),
  system: z.string().trim().min(1).max(60),
  item: z.string().trim().min(1).max(80),
  status: z.enum(["unchecked", "good", "note", "attention", "watch", "urgent"]),
  note: z.string().trim().max(300).nullable().optional(),
  recommendedText: z.string().trim().max(200).nullable().optional(),
  recommendedPricePt: ptIn.nonnegative().nullable().optional(),
  photoId: z.uuid().nullable().optional(),
});

async function load(db: Db, workOrderId: string) {
  const [wo] = await db.select({ id: workOrders.id, vehicleId: workOrders.vehicleId, status: workOrders.status }).from(workOrders).where(eq(workOrders.id, workOrderId));
  if (!wo) throw new AppError(404, "not_found", "أمر الشغل غير موجود.");
  const [report] = await db.select().from(conditionReports).where(eq(conditionReports.workOrderId, workOrderId));
  return { wo, report };
}

/** A «تقرير حالة» job needs its report written (a diagnosis or one check done) before it is billed, ready or closed. */
export async function requireReport(db: Db, wo: { id: string; type: string | null }) {
  if (wo.type !== "condition") return;
  const [report] = await db.select().from(conditionReports).where(eq(conditionReports.workOrderId, wo.id));
  const done = report && (report.summary || (await db.select({ id: conditionItems.id }).from(conditionItems).where(and(eq(conditionItems.reportId, report.id), ne(conditionItems.status, "unchecked"))).limit(1)).length);
  if (!done) throw new AppError(422, "report_required", "أمر «تقرير حالة»: اكتب تقرير الحالة واحفظه الأول.");
}

export function conditionRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  // Reading: the job's users (workOrder.edit, as the job's photos and signature) and whoever writes the report.
  app.get("/work-orders/:id/condition", { preHandler: [auth, requireAnyPerm(["workOrder.edit", "conditionReport.manage"])] }, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { report } = await load(db, id);
    const [by] = report?.createdBy ? await db.select({ name: users.displayName }).from(users).where(eq(users.id, report.createdBy)) : [];
    const list = await getSetting<{ system: string; item: string }[]>(db, "condition.checklist");
    if (report) {
      const rows = await db.select().from(conditionItems).where(eq(conditionItems.reportId, report.id)).orderBy(asc(conditionItems.createdAt));
      // A check the engineer added under a section himself (not on the checklist in Settings) can be renamed or removed.
      const listed = new Set(list.map((x) => `${x.system}\u0000${x.item}`));
      const marked = rows.map((x) => ({ ...x, custom: !listed.has(`${x.system}\u0000${x.item}`) }));
      // Reception only: the findings, never the estimated repair costs.
      const items = seesBillPrice(actorOf(req)) ? marked : marked.map((x) => ({ ...x, recommendedPricePt: null }));
      return { saved: true, updatedAt: report.updatedAt, summary: report.summary, by: by?.name ?? null, items };
    }
    return { saved: false, updatedAt: null, summary: null, by: null, items: list.map((x) => ({ ...x, custom: false, status: "unchecked", note: null, recommendedText: null, recommendedPricePt: null, photoId: null })) };
  });

  // Writing needs «تقارير الحالة» (conditionReport.manage).
  app.put("/work-orders/:id/condition", { preHandler: [auth, requirePerm("conditionReport.manage")] }, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { items, summary } = z.object({ items: z.array(Item).min(1).max(200), summary: z.string().trim().max(4000).nullable().optional() }).parse(req.body);
    const actor = actorOf(req);
    return db.transaction(async (tx) => {
      const { wo, report } = await load(tx as unknown as Db, id);
      // The engineer's findings are a record of what was on the car: once the job is delivered or closed they stay as written.
      if (wo.status !== "open" && wo.status !== "ready") throw new AppError(409, "work_order_closed", "أمر الشغل اتقفل، وتقرير الحالة بتاعه مايتغيرش.");
      const reportId = report?.id ?? uuidv7();
      if (!report) await tx.insert(conditionReports).values({ id: reportId, workOrderId: id, vehicleId: wo.vehicleId, summary: summary || null, createdBy: actor.id, deviceId: actor.deviceId ?? null });
      else {
        await tx.update(conditionReports).set({ summary: summary || null, updatedAt: new Date() }).where(eq(conditionReports.id, reportId));
        // the list sent is the whole report: a finding the engineer removed goes
        const kept = items.map((x) => x.id).filter((x): x is string => !!x);
        await tx.delete(conditionItems).where(kept.length ? and(eq(conditionItems.reportId, reportId), notInArray(conditionItems.id, kept)) : eq(conditionItems.reportId, reportId));
      }
      const now = Date.now();
      for (const [i, it] of items.entries()) {
        // Someone who cannot see the estimates neither sets nor clears them.
        const price = seesBillPrice(actor) ? { recommendedPricePt: it.recommendedPricePt ?? null } : it.id ? {} : { recommendedPricePt: null };
        const values = { system: it.system, item: it.item, status: it.status, note: it.note ?? null, recommendedText: it.recommendedText ?? null, ...price, photoId: it.photoId ?? null };
        if (it.id) await tx.update(conditionItems).set({ ...values, updatedAt: new Date() }).where(and(eq(conditionItems.id, it.id), eq(conditionItems.reportId, reportId)));
        else await tx.insert(conditionItems).values({ id: uuidv7(now + i), reportId, ...values, createdAt: new Date(now + i), createdBy: actor.id });
      }
      await audit(tx as unknown as Db, actor, "condition.save", "work_order", id, null, { items: items.length });
      return { id: reportId };
    });
  });

  /** Picked recommendations become labor lines at the recommended price (Admin only: free prices, D-61). */
  app.post("/work-orders/:id/condition/convert", { preHandler: auth }, async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { itemIds } = z.object({ itemIds: z.array(z.uuid()).min(1).max(100) }).parse(req.body);
    const actor = actorOf(req);
    if (!can(actor, "item.manage")) throw new AppError(403, "forbidden", "تحويل الأعمال المقترحة بأسعارها لأمر الشغل من صلاحية الإدارة.");
    const { wo, report } = await load(db, id);
    if (!report) throw new AppError(409, "no_report", "احفظ تقرير الحالة أولًا.");
    if (wo.status !== "open" && wo.status !== "ready") throw new AppError(409, "work_order_closed", "أمر الشغل مقفول.");
    const picked = (await db.select().from(conditionItems).where(eq(conditionItems.reportId, report.id))).filter((x) => itemIds.includes(x.id) && (x.recommendedText || x.recommendedPricePt != null));
    for (const x of picked) await db.insert(docLines).values({ id: uuidv7(), workOrderId: id, category: "labor", name: x.recommendedText || `إصلاح ${x.item}`, qtyMilli: 1000, unitPricePt: x.recommendedPricePt ?? 0, createdBy: actor.id, deviceId: actor.deviceId ?? null });
    await audit(db, actor, "condition.convert", "work_order", id, null, { items: picked.map((x) => x.id) });
    reply.status(201);
    return { added: picked.length };
  });
}
