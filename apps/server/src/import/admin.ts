/** The user the import scripts record as the creator (items, labor): the first active admin, or none. */
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { users } from "../db/schema";

export async function importAdmin(db: Db): Promise<{ id: string } | undefined> {
  const [admin] = await db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.active, true))).limit(1);
  return admin;
}
