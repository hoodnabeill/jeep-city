/**
 * Load the shop's own item list into the inventory with ZERO stock: name, sale price and cost (kept as the average cost,
 * so profit is right from the first sale). The list is JSON made from the shop's inventory Excel: [{name, price, cost}].
 * Type from the name: «زيت …» oil, «مياه …» material, anything else a part. Codes P-0001 / O-0001 / M-0001 in list order.
 * Refuses to run if the inventory already has stock items, so it cannot double the list.
 * Usage: PGLITE_DIR=./.data/byte npx tsx src/import/items.ts <items.json>   (or DATABASE_URL=... on the shop server)
 */
import { readFileSync } from "node:fs";
import { and, eq, ne, count } from "drizzle-orm";
import { searchKey, uuidv7 } from "@jc/core";
import { loadConfig } from "../config";
import { openDb } from "../db/client";
import { auditLog, items, itemVariants, stockLevels, users } from "../db/schema";
import { mainWarehouseId } from "../modules/stock";

type Row = { name: string; price: number | null; cost: number | null };
const file = process.argv[2];
if (!file) { console.error("Usage: npx tsx src/import/items.ts <items.json>"); process.exit(1); }
const rows = (JSON.parse(readFileSync(file, "utf8")) as Row[]).filter((r) => r.name?.trim());

const cfg = loadConfig();
const { db, close } = await openDb({ databaseUrl: cfg.databaseUrl, dataDir: cfg.pgliteDir });
const [{ n }] = await db.select({ n: count() }).from(items).where(ne(items.type, "labor"));
if (n) { console.error(`The inventory already has ${n} items. This import only runs into an empty inventory.`); process.exit(1); }
const [admin] = await db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.active, true))).limit(1);

const pt = (egp: number | null) => Math.round((egp ?? 0) * 100);
const kind = (name: string) => (/^زيت/.test(name) ? { type: "oil" as const, unit: "عبوة", prefix: "O" } : /^مياه/.test(name) ? { type: "material" as const, unit: "عبوة", prefix: "M" } : { type: "part" as const, unit: "قطعة", prefix: "P" });
const next: Record<string, number> = {};
const noPrice: string[] = [];

await db.transaction(async (tx) => {
  const warehouseId = await mainWarehouseId(tx as never);
  for (const r of rows) {
    const name = r.name.replace(/\s+/g, " ").trim();
    const k = kind(name);
    next[k.prefix] = (next[k.prefix] ?? 0) + 1;
    const itemId = uuidv7(), variantId = uuidv7();
    if (!r.price) noPrice.push(name);
    await tx.insert(items).values({ id: itemId, code: `${k.prefix}-${String(next[k.prefix]).padStart(4, "0")}`, nameAr: name, nameKey: searchKey(name), type: k.type, unit: k.unit, trackStock: true, active: true, createdBy: admin?.id ?? null });
    await tx.insert(itemVariants).values({ id: variantId, itemId, grade: null, sellPricePt: pt(r.price), minQtyMilli: 0, active: true, createdBy: admin?.id ?? null });
    // Zero on hand, but the cost is known: it becomes the average cost the first sale's profit uses.
    await tx.insert(stockLevels).values({ variantId, warehouseId, qtyMilli: 0, avgCostPt: pt(r.cost) });
  }
  await tx.insert(auditLog).values({ id: uuidv7(), userId: admin?.id ?? null, action: "items.import", entity: "item", after: { count: rows.length, from: file.split(/[\\/]/).pop() } });
});
console.log(JSON.stringify({ imported: rows.length, byType: next, noPrice }, null, 1));
await close();
