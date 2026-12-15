/**
 * Stock count (جرد): anyone with stockCount.enter counts shelves by scanning or typing; stockCount.approve posts the
 * differences as `count` movements. One warehouse, so a count is just a list of counted variants.
 * A count has a scope (free | all | category | location). The scope is live: its items are computed when read.
 */
import { and, desc, eq, getTableColumns, gt, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { can, MILLI, uuidv7 } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import { itemCategories, items, itemVariants, stockCountLines, stockCounts, stockLevels, stockMovements, users } from "../db/schema";
import { AppError, notFound } from "../errors";
import { Id, int, qtyIn } from "../http";
import { level, lockLevel, mainWarehouseId, move } from "./stock";

async function openCount(db: Db, id: string, lock?: "share") {
  const q = db.select().from(stockCounts).where(eq(stockCounts.id, id));
  const [c] = lock ? await q.for(lock) : await q;
  if (!c) throw notFound("الجرد");
  if (c.status !== "open") throw new AppError(409, "count_closed", "الجرد ده اتقفل، مينفعش يتعدل.");
  return c;
}

const scopeLabel = sql<string | null>`case ${stockCounts.scope} when 'all' then ${"كل المخزن"}::text when 'location' then ${stockCounts.scopeValue}
  when 'category' then (select c.name from item_categories c where c.id::text = ${stockCounts.scopeValue}) end`;

/** Display names of who approved (list and detail) and who started (detail) a count; null when absent. Qualified by hand: a one-table select renders bare column names, and users has its own created_by. */
const approverName = sql<string | null>`(select u.display_name from users u where u.id = stock_counts.approved_by)`;
const creatorName = sql<string | null>`(select u.display_name from users u where u.id = stock_counts.created_by)`;

const lineFields = { code: items.code, name: items.nameAr, unit: items.unit, location: items.location, grade: itemVariants.grade, barcode: itemVariants.barcode, itemId: items.id };

/** The active variants of non-archived, stock-tracked items in a count's scope, with the live level. Empty for free counts. */
async function scopeVariants(db: Db, c: { scope: string; scopeValue: string | null }) {
  if (c.scope === "free") return [];
  const where = [eq(items.trackStock, true), isNull(items.archivedAt), eq(itemVariants.active, true), isNull(itemVariants.archivedAt)];
  if (c.scope === "category") where.push(sql`${items.categoryId}::text = ${c.scopeValue}`);
  if (c.scope === "location") where.push(eq(items.location, c.scopeValue ?? ""));
  return db.select({ variantId: itemVariants.id, ...lineFields, qtyMilli: sql<number>`coalesce(${stockLevels.qtyMilli}, 0)::float8`, avgCostPt: sql<number>`coalesce(${stockLevels.avgCostPt}, 0)::float8` })
    .from(itemVariants).innerJoin(items, eq(items.id, itemVariants.itemId)).leftJoin(stockLevels, eq(stockLevels.variantId, itemVariants.id)).where(and(...where));
}

/** Has another count or a manual adjustment moved this variant after `after`? Then approving would post the same difference twice. */
async function movedSince(tx: Db, countId: string, variantId: string, after: SQL) {
  const [m] = await tx.select({ id: stockMovements.id }).from(stockMovements).where(and(
    eq(stockMovements.variantId, variantId), inArray(stockMovements.kind, ["count", "adjustment"]), sql`${stockMovements.refId} is distinct from ${countId}`, after,
  )).limit(1);
  return !!m;
}

/**
 * Set a variant's counted quantity. The system quantity is snapped at the same moment, so sales made while the
 * shelf is being counted do not show up as a shortage.
 */
async function setLine(db: Db, countId: string, variantId: string, counted: (prev: number) => number, actorId: string) {
  return db.transaction(async (tx) => {
    // Shared lock on the header: approve takes it FOR UPDATE, so a scan and an approve never interleave.
    await openCount(tx, countId, "share");
    // Same pattern as lockLevel: make sure the line exists, then lock it, so two first scans both add (no unique-index 500).
    await tx.insert(stockCountLines).values({ id: uuidv7(), countId, variantId, countedQtyMilli: 0, systemQtyMilli: 0, createdBy: actorId }).onConflictDoNothing();
    const [prev] = await tx.select().from(stockCountLines).where(and(eq(stockCountLines.countId, countId), eq(stockCountLines.variantId, variantId))).for("update");
    const countedQtyMilli = counted(prev.countedQtyMilli);
    if (countedQtyMilli < 0) throw new AppError(422, "bad_qty", "الكمية المعدودة مينفعش تبقى بالسالب.");
    const systemQtyMilli = (await level(tx, variantId)).qtyMilli;
    await tx.update(stockCountLines).set({ countedQtyMilli, systemQtyMilli, updatedAt: new Date() }).where(eq(stockCountLines.id, prev.id));
    return { variantId, countedQtyMilli, systemQtyMilli };
  });
}

export function countRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const enter = [auth, requirePerm("stockCount.enter")];
  const approve = [auth, requirePerm("stockCount.approve")];

  app.get("/stock-counts", { preHandler: enter }, async () => {
    const rows = await db.select({
      id: stockCounts.id, status: stockCounts.status, note: stockCounts.note, createdAt: stockCounts.createdAt, approvedAt: stockCounts.approvedAt, scope: stockCounts.scope, scopeValue: stockCounts.scopeValue, scopeLabel,
      by: users.displayName, closedBy: approverName, lines: sql<number>`(select count(*)::int from stock_count_lines l where l.count_id = ${stockCounts.id})`,
    }).from(stockCounts).leftJoin(users, eq(users.id, stockCounts.createdBy)).orderBy(desc(stockCounts.createdAt)).limit(100);
    // shortcut: one scope query per open count, fine for a few open counts; move to one SQL if dozens stay open
    return Promise.all(rows.map(async ({ scopeValue, ...r }) => {
      if (r.status !== "open" || r.scope === "free") return { ...r, scopeTotal: null, scopeCounted: null };
      const inScope = new Set((await scopeVariants(db, { scope: r.scope, scopeValue })).map((v) => v.variantId));
      const counted = await db.select({ v: stockCountLines.variantId }).from(stockCountLines).where(eq(stockCountLines.countId, r.id));
      return { ...r, scopeTotal: inScope.size, scopeCounted: counted.filter((l) => inScope.has(l.v)).length };
    }));
  });

  app.post("/stock-counts", { preHandler: enter }, async (req, reply) => {
    const b = z.object({
      note: z.string().trim().min(1, "اكتب اسم للجرد، زي: رف A.").max(120),
      scope: z.enum(["free", "all", "category", "location"]).default("free"),
      scopeValue: z.string().trim().max(120).nullish(),
    }).parse(req.body);
    let scopeValue: string | null = null;
    if (b.scope === "category") {
      const id = z.uuid().safeParse(b.scopeValue).data;
      const [cat] = id ? await db.select({ id: itemCategories.id }).from(itemCategories).where(and(eq(itemCategories.id, id), isNull(itemCategories.archivedAt))) : [];
      if (!cat) throw new AppError(422, "bad_scope", "اختار المجموعة.");
      scopeValue = cat.id;
    }
    if (b.scope === "location") {
      if (!b.scopeValue) throw new AppError(422, "bad_scope", "اختار الرف.");
      scopeValue = b.scopeValue;
    }
    const id = uuidv7();
    await db.insert(stockCounts).values({ id, note: b.note, scope: b.scope, scopeValue, createdBy: actorOf(req).id });
    await audit(db, actorOf(req), "stock_count.open", "stock_count", id, null, { note: b.note, scope: b.scope, scopeValue });
    reply.status(201);
    return { id };
  });

  app.get("/stock-counts/:id", { preHandler: enter }, async (req) => {
    const { id } = Id.parse(req.params);
    const [c] = await db.select({ ...getTableColumns(stockCounts), scopeLabel, createdByName: creatorName, approvedByName: approverName }).from(stockCounts).where(eq(stockCounts.id, id));
    if (!c) throw notFound("الجرد");
    const showCost = can(actorOf(req), "cost.view");
    const lines = await db.select({ l: stockCountLines, ...lineFields, avgCostPt: stockLevels.avgCostPt })
      .from(stockCountLines).innerJoin(itemVariants, eq(itemVariants.id, stockCountLines.variantId)).innerJoin(items, eq(items.id, itemVariants.itemId))
      .leftJoin(stockLevels, eq(stockLevels.variantId, stockCountLines.variantId)).where(eq(stockCountLines.countId, id));
    const scope = await scopeVariants(db, c);
    const inScope = new Set(scope.map((v) => v.variantId));
    const counted = new Set(lines.map((r) => r.l.variantId));
    const rows = [
      ...lines.map(({ l, avgCostPt, ...r }) => {
        const diffMilli = l.countedQtyMilli - l.systemQtyMilli;
        return {
          variantId: l.variantId, ...r, inScope: c.scope === "free" || inScope.has(l.variantId),
          systemQtyMilli: l.systemQtyMilli, countedQtyMilli: l.countedQtyMilli as number | null, diffMilli: diffMilli as number | null,
          ...(showCost ? { diffValuePt: Math.round((diffMilli * (avgCostPt ?? 0)) / MILLI) } : {}),
        };
      }),
      // Open scoped counts also list what nobody has counted yet, at the live level (the zero preview on approve).
      ...(c.status === "open" ? scope.filter((v) => !counted.has(v.variantId)) : []).map(({ qtyMilli, avgCostPt, ...r }) => ({
        ...r, inScope: true, systemQtyMilli: qtyMilli, countedQtyMilli: null, diffMilli: null,
        ...(showCost ? { stockValuePt: Math.round((qtyMilli * avgCostPt) / MILLI) } : {}),
      })),
    ];
    // Location (empty last, as Postgres sorts nulls), then code.
    const byText = (a: string | null, b: string | null) => (a ?? "") === (b ?? "") ? 0 : !a ? 1 : !b ? -1 : a < b ? -1 : 1;
    rows.sort((a, b) => byText(a.location, b.location) || byText(a.code, b.code));
    return { ...c, lines: rows };
  });

  /** Type a quantity for a variant (replaces what was counted). */
  app.put("/stock-counts/:id/lines", { preHandler: enter }, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ variantId: z.uuid(), countedQtyMilli: qtyIn.nonnegative() }).parse(req.body);
    return setLine(db, id, b.variantId, () => b.countedQtyMilli, actorOf(req).id);
  });

  /** A scanner reads a label (barcode) or an item code: add one unit to that variant. The ± buttons send a variant and a delta. */
  app.post("/stock-counts/:id/scan", { preHandler: enter }, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.union([
      z.object({ code: z.string().trim().min(1).max(64) }),
      z.object({ variantId: z.uuid(), delta: z.union([z.literal(1), z.literal(-1)]) }),
    ]).parse(req.body);
    let v: { id: string } | undefined;
    if ("code" in b) {
      [v] = await db.select({ id: itemVariants.id }).from(itemVariants).where(eq(itemVariants.barcode, b.code));
      if (!v) {
        const byCode = await db.select({ id: itemVariants.id }).from(itemVariants).innerJoin(items, eq(items.id, itemVariants.itemId)).where(eq(items.code, b.code));
        if (byCode.length > 1) throw new AppError(409, "pick_grade", "الصنف ده ليه أكتر من جودة: اختاره من البحث أو امسح ملصق الجودة نفسها.");
        v = byCode[0];
      }
      if (!v) throw new AppError(404, "not_found", `مفيش صنف بالكود ده: ${b.code}`);
    } else {
      [v] = await db.select({ id: itemVariants.id }).from(itemVariants).where(eq(itemVariants.id, b.variantId));
      if (!v) throw notFound("الصنف");
    }
    const delta = ("delta" in b ? b.delta : 1) * MILLI;
    return setLine(db, id, v.id, (prev) => prev + delta, actorOf(req).id);
  });

  app.delete("/stock-counts/:id/lines/:variantId", { preHandler: enter }, async (req) => {
    const { id, variantId } = z.object({ id: z.uuid(), variantId: z.uuid() }).parse(req.params);
    await db.transaction(async (tx) => {
      await openCount(tx, id, "share");
      await tx.delete(stockCountLines).where(and(eq(stockCountLines.countId, id), eq(stockCountLines.variantId, variantId)));
    });
    return { ok: true };
  });

  /** Post every difference as a `count` movement, once. */
  app.post("/stock-counts/:id/approve", { preHandler: approve }, async (req) => {
    const { id } = Id.parse(req.params);
    const { zeroUncounted } = z.object({ zeroUncounted: z.boolean().default(false) }).parse(req.body ?? {});
    const actor = actorOf(req);
    return db.transaction(async (tx) => {
      const [c] = await tx.select().from(stockCounts).where(eq(stockCounts.id, id)).for("update");
      if (!c) throw notFound("الجرد");
      if (c.status !== "open") throw new AppError(409, "count_closed", "الجرد ده اتقفل قبل كده.");
      let zeroed = 0, skipped = 0;
      if (zeroUncounted && c.scope !== "free") {
        const counted = new Set((await tx.select({ v: stockCountLines.variantId }).from(stockCountLines).where(eq(stockCountLines.countId, id))).map((r) => r.v));
        const warehouseId = await mainWarehouseId(tx);
        for (const v of await scopeVariants(tx, c)) {
          if (counted.has(v.variantId)) continue;
          // Both created_at values come from the DB clock.
          if (await movedSince(tx, id, v.variantId, sql`${stockMovements.createdAt} > (select created_at from stock_counts where id = ${id})`)) { skipped++; continue; }
          const lvl = await lockLevel(tx, v.variantId, warehouseId);
          await tx.insert(stockCountLines).values({ id: uuidv7(), countId: id, variantId: v.variantId, countedQtyMilli: 0, systemQtyMilli: lvl.qtyMilli, createdBy: actor.id });
          zeroed++;
        }
      }
      const lines = await tx.select().from(stockCountLines).where(eq(stockCountLines.countId, id));
      let posted = 0;
      for (const l of lines) {
        const diff = l.countedQtyMilli - l.systemQtyMilli;
        if (!diff) continue;
        // A line's server_seq rises on every update, and movements take theirs from the same change_seq: exact, no clock.
        if (await movedSince(tx, id, l.variantId, gt(stockMovements.serverSeq, l.serverSeq))) { skipped++; continue; }
        await move(tx, actor, { variantId: l.variantId, qtyMilli: diff, kind: "count", refType: "stock_count", refId: id, reason: `جرد: ${c.note ?? ""}` });
        posted++;
      }
      await tx.update(stockCounts).set({ status: "approved", approvedBy: actor.id, approvedAt: new Date(), updatedAt: new Date() }).where(eq(stockCounts.id, id));
      const result = { lines: lines.length, posted, zeroed, skipped };
      await audit(tx, actor, "stock_count.approve", "stock_count", id, null, result);
      return result;
    });
  });

  app.post("/stock-counts/:id/cancel", { preHandler: approve }, async (req) => {
    const { id } = Id.parse(req.params);
    await db.transaction(async (tx) => {
      // Only while still open: an approve that got in first keeps its «approved» (its stock movements are posted).
      const [done] = await tx.update(stockCounts).set({ status: "cancelled", updatedAt: new Date() }).where(and(eq(stockCounts.id, id), eq(stockCounts.status, "open"))).returning({ id: stockCounts.id });
      if (!done) { await openCount(tx, id); throw new AppError(409, "count_closed", "الجرد ده اتقفل قبل كده."); } // openCount says why: not found, or already closed
      await audit(tx, actorOf(req), "stock_count.cancel", "stock_count", id);
    });
    return { ok: true };
  });
}
