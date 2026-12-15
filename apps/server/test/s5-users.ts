/** Test accounts with their own permission switches (who sees what, S5). Each logs in from its own address (login limit). */
import { eq } from "drizzle-orm";
import { createUser } from "../src/bootstrap";
import { users } from "../src/db/schema";
import type { setup } from "./helpers";

type T = Awaited<ReturnType<typeof setup>>;
let n = 0;

export async function userWith(t: T, permissions: string[] | null, o: { role?: "admin" | "engineer"; owner?: boolean; priceHistoryLimit?: number | null } = {}) {
  const i = ++n;
  const u = { username: `s5-user-${i}`, displayName: `مستخدم ${i}`, role: o.role ?? ("engineer" as const), password: "s5-pass-12345" };
  const id = await createUser(t.db, u);
  await t.db.update(users).set({ permissions, isOwner: !!o.owner, priceHistoryLimit: o.priceHistoryLimit ?? null }).where(eq(users.id, id));
  const token = (await t.login(u, `10.9.${Math.floor(i / 200)}.${(i % 200) + 1}`)).accessToken;
  return { id, token };
}
