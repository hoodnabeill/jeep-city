/** Items with grade variants, stock levels, movements, packages. Cost and profit are Admin-only (D-20). */
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { can, searchKey, seesShelfPrice, uuidv7, type PermissionHolder } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import { docLines, itemCategories, items, itemVariants, packageLines, payments, servicePackages, statements, stockLevels, stockMovements, users, workOrders } from "../db/schema";
import { AppError, notFound } from "../errors";
import { move } from "./stock";
import { once } from "./repeat";
import { Id, int, ptIn, qtyIn } from "../http";

const VariantIn = z.object({
  id: z.uuid().optional(),
  grade: z.enum(["original", "copy", "used"]).nullable().default(null),
  sellPricePt: ptIn.nonnegative(),
  barcode: z.string().trim().max(64).nullable().optional(),
  minQtyMilli: qtyIn.nonnegative().default(0),
  active: z.boolean().default(true),
  /** opening stock when the variant is created (import / first setup) */
  openingQtyMilli: qtyIn.nonnegative().optional(),
  openingCostPt: ptIn.nonnegative().optional(),
});
/** On PATCH an omitted variant field means "keep it"; the creation defaults would silently reset grade, minimum and active. */
const VariantPatch = VariantIn.extend({ grade: VariantIn.shape.grade.removeDefault().optional(), minQtyMilli: qtyIn.nonnegative().optional(), active: z.boolean().optional() });
const ItemIn = z.object({
  id: z.uuid().optional(),
  /** optional on create: the next free N-<n> is generated */
  code: z.string().trim().min(1).max(32),
  nameAr: z.string().trim().min(2).max(120),
  nameEn: z.string().trim().max(120).nullable().optional(),
  type: z.enum(["part", "oil", "material", "labor", "paint"]),
  categoryId: z.uuid().nullable().optional(),
  unit: z.string().trim().min(1).max(20),
  location: z.string().trim().max(40).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  trackStock: z.boolean().optional(),
  active: z.boolean().default(true),
  /** labor only: lines added from it bill as «خدمات» (washing) */
  isService: z.boolean().optional(),
  variants: z.array(VariantIn).min(1).max(5),
});

type VariantRow = Omit<typeof itemVariants.$inferSelect, "sellPricePt"> & { sellPricePt?: number; qtyMilli: number; avgCostPt?: number };

/**
 * The one low-stock rule (H3), for the list, the items filter, the home count and the report: a live variant of a
 * live, stock-tracked item that has a minimum, with its stock at or under it (no stock row = 0). The query must have
 * items, item_variants and stock_levels (left join on the variant).
 */
export const lowStockWhere = () => and(isNull(items.archivedAt), isNull(itemVariants.archivedAt), eq(items.trackStock, true),
  sql`${itemVariants.minQtyMilli} > 0 and coalesce(${stockLevels.qtyMilli}, 0) <= ${itemVariants.minQtyMilli}`);

/** Every variant under its minimum (lowStockWhere), with its item id. */
const lowVariants = (db: Db) => db.select({ id: itemVariants.id, itemId: itemVariants.itemId }).from(itemVariants)
  .innerJoin(items, eq(items.id, itemVariants.itemId)).leftJoin(stockLevels, eq(stockLevels.variantId, itemVariants.id)).where(lowStockWhere());

/** Items + their variants + on-hand; cost and selling price only when the caller may see them. Searches stop at 500 items; `all` lists every match. */
export async function loadItems(db: Db, who: PermissionHolder, where?: ReturnType<typeof and>, opts: { all?: boolean } = {}) {
  const q = db.select().from(items).where(and(isNull(items.archivedAt), where)).orderBy(items.code);
  const its = await (opts.all ? q : q.limit(500));
  if (!its.length) return [];
  const vs = await db.select({ v: itemVariants, qtyMilli: stockLevels.qtyMilli, avgCostPt: stockLevels.avgCostPt })
    .from(itemVariants).leftJoin(stockLevels, eq(stockLevels.variantId, itemVariants.id))
    .where(and(inArray(itemVariants.itemId, its.map((i) => i.id)), isNull(itemVariants.archivedAt)));
  const showCost = can(who, "cost.view"), showPrice = seesShelfPrice(who);
  return its.map((i) => ({
    ...i,
    variants: vs.filter((r) => r.v.itemId === i.id).map((r): VariantRow => {
      const { sellPricePt, ...v } = r.v;
      return { ...v, ...(showPrice ? { sellPricePt } : {}), qtyMilli: r.qtyMilli ?? 0, ...(showCost ? { avgCostPt: r.avgCostPt ?? 0 } : {}) };
    }),
  }));
}

export function itemRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const view = [auth, requirePerm("item.view")];
  const manage = [auth, requirePerm("item.manage")];

  app.get("/items", { preHandler: view }, async (req) => {
    const q = z.object({ q: z.string().max(80).optional(), type: z.enum(["part", "oil", "material", "labor", "paint"]).optional(), low: z.enum(["1", "true", "0", "false"]).optional(), location: z.string().trim().max(60).optional() }).parse(req.query);
    const key = q.q ? searchKey(q.q) : "";
    // «تحت الحد الأدنى»: every item with a low variant, not only those among the first 500 by code.
    const lowIds = q.low === "1" || q.low === "true" ? [...new Set((await lowVariants(db)).map((v) => v.itemId))] : null;
    let list = await loadItems(db, actorOf(req), and(
      lowIds ? inArray(items.id, lowIds) : undefined,
      q.type ? eq(items.type, q.type) : undefined,
      q.location ? eq(items.location, q.location) : undefined,
      key ? or(ilike(items.nameKey, `%${key}%`), ilike(items.code, `%${q.q!.trim()}%`), ilike(items.nameEn, `%${q.q!.trim()}%`)) : undefined,
    ), { all: !!lowIds });
    if (key && !list.length) {
      // A scanner sends the full barcode: resolve it to its item.
      const [v] = await db.select({ itemId: itemVariants.itemId }).from(itemVariants).where(eq(itemVariants.barcode, q.q!.trim()));
      if (v) list = await loadItems(db, actorOf(req), and(eq(items.id, v.itemId), lowIds ? inArray(items.id, lowIds) : undefined));
    }
    return list;
  });

  /**
   * Barcodes for QR labels: a variant without one gets "JC" + 8 digits, once. Plain ASCII so any keyboard-wedge
   * scanner types it back correctly (Byte item codes are Arabic text).
   */
  app.post("/items/barcodes", { preHandler: view }, async (req) => {
    const { variantIds } = z.object({ variantIds: z.array(z.uuid()).min(1).max(500) }).parse(req.body);
    const rows = await db.select({ id: itemVariants.id, barcode: itemVariants.barcode }).from(itemVariants).where(inArray(itemVariants.id, variantIds));
    for (const r of rows.filter((x) => !x.barcode)) {
      for (let attempt = 0; !r.barcode; attempt++) {
        const code = `JC${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
        const [taken] = await db.select({ id: itemVariants.id }).from(itemVariants).where(eq(itemVariants.barcode, code));
        if (taken) { if (attempt > 20) throw new AppError(500, "barcode_space", "تعذر إنشاء باركود جديد."); continue; }
        await db.update(itemVariants).set({ barcode: code, updatedAt: new Date() }).where(and(eq(itemVariants.id, r.id), isNull(itemVariants.barcode)));
        r.barcode = code;
      }
    }
    if (rows.length) await audit(db, actorOf(req), "items.barcodes", "item_variant", undefined, null, rows.map((r) => ({ id: r.id, barcode: r.barcode })));
    return rows;
  });

  /** Shelf names in use, for the shelf filter. */
  app.get("/items/locations", { preHandler: view }, async () =>
    (await db.selectDistinct({ l: items.location }).from(items).where(and(isNull(items.archivedAt), sql`${items.location} is not null and ${items.location} <> ''`)).orderBy(items.location)).map((r) => r.l));

  app.get("/items/low-stock", { preHandler: view }, async (req) => {
    const low = await lowVariants(db);
    const lowIds = new Set(low.map((v) => v.id));
    const list = low.length ? await loadItems(db, actorOf(req), inArray(items.id, [...new Set(low.map((v) => v.itemId))]), { all: true }) : [];
    return list.flatMap((i) => i.variants.filter((v) => lowIds.has(v.id)).map((v) => ({ item: { id: i.id, code: i.code, nameAr: i.nameAr, unit: i.unit }, variant: v })));
  });

  app.get("/items/:id", { preHandler: view }, async (req) => {
    const { id } = Id.parse(req.params);
    const [it] = await loadItems(db, actorOf(req), eq(items.id, id));
    if (!it) throw notFound("الصنف");
    const showCost = can(actorOf(req), "cost.view");
    const moves = await db.select({ m: stockMovements, by: users.displayName }).from(stockMovements).leftJoin(users, eq(users.id, stockMovements.createdBy))
      .where(inArray(stockMovements.variantId, it.variants.map((v) => v.id))).orderBy(desc(stockMovements.createdAt)).limit(100);
    // Consumption = parts that left for work orders and direct sales, net of what came back.
    const used = sql`${stockMovements.kind} in ('issue_out', 'issue_return', 'sale_out', 'sales_return')`;
    const stats = await db.select({
      variantId: stockMovements.variantId,
      used30Milli: sql<string>`coalesce(-sum(${stockMovements.qtyMilli}) filter (where ${used} and ${stockMovements.createdAt} >= now() - interval '30 days'), 0)`,
      used90Milli: sql<string>`coalesce(-sum(${stockMovements.qtyMilli}) filter (where ${used} and ${stockMovements.createdAt} >= now() - interval '90 days'), 0)`,
      lastUsedAt: sql<string | null>`max(${stockMovements.createdAt}) filter (where ${stockMovements.kind} in ('issue_out', 'sale_out'))`,
    }).from(stockMovements).where(inArray(stockMovements.variantId, it.variants.map((v) => v.id))).groupBy(stockMovements.variantId);
    return { ...it, stats: stats.map((s) => ({ variantId: s.variantId, used30Milli: Number(s.used30Milli), used90Milli: Number(s.used90Milli), lastUsedAt: s.lastUsedAt })), movements: moves.map(({ m, by }) => ({ id: m.id, at: m.createdAt, variantId: m.variantId, kind: m.kind, qtyMilli: m.qtyMilli, refType: m.refType, refId: m.refId, reason: m.reason, by, ...(showCost ? { unitCostPt: m.unitCostPt } : {}) })) };
  });

  app.post("/items", { preHandler: manage }, async (req, reply) => {
    const input = ItemIn.omit({ code: true }).extend({ code: ItemIn.shape.code.optional() }).parse(req.body);
    const actor = actorOf(req);
    const id = input.id ?? uuidv7();
    const r = await once(db, actor, items, input.id, async (tx) => {
      let code = input.code;
      if (!code) {
        const [m] = await tx.select({ n: sql<string>`coalesce(max(substring(${items.code} from '^N-(\\d+)$')::bigint), 0)` }).from(items);
        code = `N-${Number(m.n) + 1}`;
      }
      const [dup] = await tx.select({ id: items.id }).from(items).where(eq(items.code, code));
      if (dup) throw new AppError(409, "code_taken", `الكود ${code} مستخدم لصنف آخر.`);
      await tx.insert(items).values({
        id, code, nameAr: input.nameAr, nameEn: input.nameEn ?? null, nameKey: searchKey(`${input.nameAr} ${input.nameEn ?? ""}`), type: input.type,
        categoryId: input.categoryId ?? null, unit: input.unit, location: input.location ?? null, notes: input.notes ?? null,
        trackStock: input.trackStock ?? input.type !== "labor", active: input.active, isService: input.type === "labor" && !!input.isService, createdBy: actor.id, deviceId: actor.deviceId ?? null,
      });
      for (const v of input.variants) {
        const vid = v.id ?? uuidv7();
        await tx.insert(itemVariants).values({ id: vid, itemId: id, grade: v.grade, sellPricePt: v.sellPricePt, barcode: v.barcode || null, minQtyMilli: v.minQtyMilli, active: v.active, createdBy: actor.id });
        if (v.openingQtyMilli) await move(tx, actor, { variantId: vid, qtyMilli: v.openingQtyMilli, kind: "opening", unitCostPt: v.openingCostPt ?? 0, refType: "item", refId: id });
      }
      await audit(tx, actor, "item.create", "item", id, null, input);
      return { id, code };
    }, (row) => ({ id: row.id, code: row.code }));
    reply.status(r.repeat ? 200 : 201);
    return r.body;
  });

  app.patch("/items/:id", { preHandler: manage }, async (req) => {
    const { id } = Id.parse(req.params);
    const input = ItemIn.partial().extend({ variants: z.array(VariantPatch).min(1).max(5).optional() }).parse(req.body);
    const actor = actorOf(req);
    await db.transaction(async (tx) => {
      const [it] = await tx.select().from(items).where(eq(items.id, id));
      if (!it) throw notFound("الصنف");
      const nameAr = input.nameAr ?? it.nameAr, nameEn = input.nameEn === undefined ? it.nameEn : input.nameEn;
      await tx.update(items).set({
        code: input.code ?? it.code, nameAr, nameEn, nameKey: searchKey(`${nameAr} ${nameEn ?? ""}`), type: input.type ?? it.type,
        categoryId: input.categoryId === undefined ? it.categoryId : input.categoryId, unit: input.unit ?? it.unit,
        location: input.location === undefined ? it.location : input.location, notes: input.notes === undefined ? it.notes : input.notes,
        trackStock: input.trackStock ?? it.trackStock, active: input.active ?? it.active, updatedAt: new Date(),
        // Only labor can be a service; lines already on work orders keep their category.
        isService: (input.type ?? it.type) === "labor" && (input.isService ?? it.isService),
      }).where(eq(items.id, id));
      // A rename reaches the lines of cars still in the shop whose statement is not fully paid; released or paid ones keep the old name.
      const code = input.code ?? it.code;
      {
        const inShop = tx.select({ id: workOrders.id }).from(workOrders).where(inArray(workOrders.status, ["open", "ready"]));
        const unpaid = tx.select({ id: statements.id }).from(statements).where(and(eq(statements.status, "final"),
          sql`coalesce((select sum(${payments.amountPt}) from ${payments} where ${payments.statementId} = ${statements.id}), 0) < ${statements.amountDuePt}`));
        await tx.update(docLines).set({ name: nameAr, code, updatedAt: new Date() }).where(and(
          eq(docLines.itemId, id), isNull(docLines.archivedAt), inArray(docLines.workOrderId, inShop),
          or(isNull(docLines.statementId), inArray(docLines.statementId, unpaid))));
      }
      for (const v of input.variants ?? []) {
        const [old] = v.id ? await tx.select().from(itemVariants).where(and(eq(itemVariants.id, v.id), eq(itemVariants.itemId, id))) : [];
        if (old) {
          await tx.update(itemVariants).set({ grade: v.grade === undefined ? old.grade : v.grade, sellPricePt: v.sellPricePt, barcode: v.barcode === undefined ? old.barcode : v.barcode || null, minQtyMilli: v.minQtyMilli ?? old.minQtyMilli, active: v.active ?? old.active, updatedAt: new Date() }).where(eq(itemVariants.id, old.id));
          if (old.sellPricePt !== v.sellPricePt) await audit(tx, actor, "item.price_change", "variant", old.id, { sellPricePt: old.sellPricePt }, { sellPricePt: v.sellPricePt });
        } else {
          await tx.insert(itemVariants).values({ id: v.id ?? uuidv7(), itemId: id, grade: v.grade ?? null, sellPricePt: v.sellPricePt, barcode: v.barcode || null, minQtyMilli: v.minQtyMilli ?? 0, active: v.active ?? true, createdBy: actor.id });
        }
      }
      await audit(tx, actor, "item.update", "item", id, it, input);
    });
    return { id };
  });

  app.get("/item-categories", { preHandler: view }, async () => db.select().from(itemCategories).where(isNull(itemCategories.archivedAt)).orderBy(itemCategories.name));
  app.post("/item-categories", { preHandler: manage }, async (req, reply) => {
    const { name } = z.object({ name: z.string().trim().min(2).max(60) }).parse(req.body);
    const id = uuidv7();
    await db.insert(itemCategories).values({ id, name, createdBy: actorOf(req).id });
    reply.status(201);
    return { id };
  });

  app.get("/packages", { preHandler: view }, async () => {
    const pks = await db.select().from(servicePackages).where(isNull(servicePackages.archivedAt));
    const lines = pks.length ? await db.select().from(packageLines).where(inArray(packageLines.packageId, pks.map((p) => p.id))) : [];
    return pks.map((p) => ({ ...p, lines: lines.filter((l) => l.packageId === p.id) }));
  });
  app.post("/packages", { preHandler: manage }, async (req, reply) => {
    const p = z.object({ name: z.string().trim().min(2).max(80), lines: z.array(z.object({ variantId: z.uuid(), qtyMilli: qtyIn.positive() })).min(1).max(20) }).parse(req.body);
    const id = uuidv7();
    await db.transaction(async (tx) => {
      await tx.insert(servicePackages).values({ id, name: p.name, createdBy: actorOf(req).id });
      await tx.insert(packageLines).values(p.lines.map((l) => ({ id: uuidv7(), packageId: id, variantId: l.variantId, qtyMilli: l.qtyMilli })));
    });
    reply.status(201);
    return { id };
  });
}
