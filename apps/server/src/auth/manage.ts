/**
 * Who may manage an account (H13): the users screen (admin.ts) and the logins screen (auth.ts) ask this one guard.
 * Owners are set only on the server (src/tools/set-owners.ts).
 * - An owner's account is that owner's alone; another owner may only fix its name, title and InstaPay number (profileOnly).
 * - An admin account is created and managed by an owner only, also before any owner is set (the stricter of the two
 *   old rules: until set-owners runs, admin accounts cannot be changed from the app).
 * - Anyone who got past settings.manage manages engineers.
 */
import type { Role } from "@jc/core";
import { AppError } from "../errors";

const OWNER_LOCKED = () => new AppError(403, "owner_locked", "حساب المالك مقفول: محدش يقدر يغيّره غير صاحبه.");
const ADMIN_OWNERS_ONLY = () => new AppError(403, "owners_only", "حسابات الإدارة يضيفها ويعدّلها المالك بس.");

/** `target` null = an account being created; `nextRole` = the role it gets or is changed to. */
export function assertCanManage(me: { id: string; owner?: boolean }, target: { id: string; isOwner: boolean; role: Role } | null, o: { profileOnly?: boolean; nextRole?: Role } = {}) {
  if (target?.isOwner && target.id !== me.id && !(me.owner && o.profileOnly)) throw OWNER_LOCKED();
  if ((target?.role === "admin" || o.nextRole === "admin") && !target?.isOwner && !me.owner) throw ADMIN_OWNERS_ONLY();
}
