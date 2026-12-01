/**
 * Build the labor list (مصنعيات) from the shop's own history. Byte kept labor as typed text on each line, so the
 * imported data has labor lines but no labor items, and the work order picker found nothing to add.
 * Every labor name used at least MIN times becomes a labor item (codes L-0001… most used first, so the quick buttons on
 * the work order show the most common jobs). The price is the one charged most recently. Spellings that differ only in
 * ه/ة, ى/ي, أ/ا or spaces count as one name; the most used spelling is kept.
 * Safe to run again: names that already have a labor item are skipped. The generic «مصنعيات» is not an item.
 * Usage: PGLITE_DIR=./.data/byte npx tsx src/import/labor.ts [MIN=3]   (or DATABASE_URL=... on the shop server)
 */
import { and, eq, isNull, like } from "drizzle-orm";
import { searchKey, uuidv7 } from "@jc/core";
import { loadConfig } from "../config";
import { openDb } from "../db/client";
import { auditLog, docLines, items, itemVariants, users } from "../db/schema";

const MIN = Number(process.argv[2] ?? 3);
const GENERIC = new Set(["مصنعيات", "مصنعيه", "مصنعية", "مصنعيه اخرى", "بند"].map(searchKey));

const cfg = loadConfig();
const { db, close } = await openDb({ databaseUrl: cfg.databaseUrl, dataDir: cfg.pgliteDir });
const [admin] = await db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.active, true))).limit(1);

const lines = await db.select({ name: docLines.name, pricePt: docLines.unitPricePt, at: docLines.createdAt }).from(docLines)
  .where(and(eq(docLines.category, "labor"), isNull(docLines.variantId), isNull(docLines.archivedAt)));

type G = { uses: number; spell: Map<string, number>; lastAt: number; pricePt: number };
const groups = new Map<string, G>();
for (const l of lines) {
  const name = l.name.replace(/\s+/g, " ").trim(), key = searchKey(name);
  if (!key || GENERIC.has(key) || /\(خصم/.test(name)) continue;
  const g = groups.get(key) ?? groups.set(key, { uses: 0, spell: new Map(), lastAt: -1, pricePt: 0 }).get(key)!;
  g.uses++;
  g.spell.set(name, (g.spell.get(name) ?? 0) + 1);
  const at = new Date(l.at).getTime();
  if (at > g.lastAt && l.pricePt > 0) { g.lastAt = at; g.pricePt = l.pricePt; }
}

const existing = new Set((await db.select({ k: items.nameKey }).from(items).where(eq(items.type, "labor"))).map((r) => r.k));
const codes = (await db.select({ c: items.code }).from(items).where(like(items.code, "L-%"))).map((r) => Number(r.c.slice(2)) || 0);
let next = Math.max(0, ...codes);
const picked = [...groups].filter(([k, g]) => g.uses >= MIN && !existing.has(k)).sort((a, b) => b[1].uses - a[1].uses);

await db.transaction(async (tx) => {
  for (const [key, g] of picked) {
    const name = [...g.spell].sort((a, b) => b[1] - a[1])[0][0];
    const itemId = uuidv7();
    await tx.insert(items).values({ id: itemId, code: `L-${String(++next).padStart(4, "0")}`, nameAr: name, nameKey: key, type: "labor", unit: "عملية", trackStock: false, active: true, createdBy: admin?.id ?? null });
    await tx.insert(itemVariants).values({ id: uuidv7(), itemId, grade: null, sellPricePt: g.pricePt, minQtyMilli: 0, active: true, createdBy: admin?.id ?? null });
  }
  if (picked.length) await tx.insert(auditLog).values({ id: uuidv7(), userId: admin?.id ?? null, action: "items.import", entity: "item", after: { labor: picked.length, minUses: MIN } });
});
console.log(JSON.stringify({ laborLines: lines.length, names: groups.size, added: picked.length, skippedExisting: [...groups].filter(([k, g]) => g.uses >= MIN && existing.has(k)).length, top: picked.slice(0, 10).map(([, g]) => [...g.spell].sort((a, b) => b[1] - a[1])[0][0]) }, null, 1));
await close();
