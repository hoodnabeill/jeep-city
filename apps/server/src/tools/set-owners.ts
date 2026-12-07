/**
 * Set the shop's owners. The ONLY way to make or remove an owner: the app has no button for it, so a stolen admin
 * login can never become an owner. Owners hold every permission and nobody else can change their accounts.
 * Usage on the shop server:  docker compose exec api npx tsx src/tools/set-owners.ts <username> [<username>] [<username>]
 * (locally: PGLITE_DIR=./.data/byte npx tsx src/tools/set-owners.ts ahmed). Everyone not listed stops being an owner.
 */
import { inArray, not } from "drizzle-orm";
import { uuidv7 } from "@jc/core";
import { loadConfig } from "../config";
import { openDb } from "../db/client";
import { auditLog, users } from "../db/schema";

const names = process.argv.slice(2).map((n) => n.trim().toLowerCase()).filter(Boolean);
if (names.length < 1 || names.length > 3) { console.error("Give 1 to 3 usernames: npx tsx src/tools/set-owners.ts <username> [<username>] [<username>]"); process.exit(1); }

const cfg = loadConfig();
const { db, close } = await openDb({ databaseUrl: cfg.databaseUrl, dataDir: cfg.pgliteDir });
const found = await db.select({ id: users.id, username: users.username, active: users.active, archivedAt: users.archivedAt }).from(users).where(inArray(users.username, names));
const missing = names.filter((n) => !found.some((u) => u.username === n && u.active && !u.archivedAt));
if (missing.length) { console.error(`Not found or not active: ${missing.join(", ")}. Nothing changed.`); await close(); process.exit(1); }

await db.transaction(async (tx) => {
  await tx.update(users).set({ isOwner: false, updatedAt: new Date() }).where(not(inArray(users.username, names)));
  // Owners are admins with every permission; their own permission list is not used.
  await tx.update(users).set({ isOwner: true, role: "admin", permissions: null, updatedAt: new Date() }).where(inArray(users.username, names));
  await tx.insert(auditLog).values({ id: uuidv7(), userId: null, action: "users.set_owners", entity: "user", after: { owners: names } });
});
console.log(`Owners now: ${names.join(", ")}`);
await close();
