/**
 * The app keeps the last server answer for each page on the device, to show it when the connection drops. A page fetched by
 * one user must never be shown to the next person on a shared PC, nor to the same user after an admin cut their permissions:
 * every cached page is filed under its owner (the user and their permissions), and only the owner reads it back.
 */
import type { PermissionHolder } from "./permissions";

export type PageCacheUser = PermissionHolder & { id: string; priceHistoryLimit?: number | null };

/** FNV-1a, 32 bits: a short stable fingerprint, not a secret. */
function fingerprint(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

/** Whose cached pages these are: the user plus what they may see. "" when nobody is logged in (nothing is cached then). */
export function pageCacheOwner(u: PageCacheUser | null | undefined): string {
  if (!u?.id) return "";
  const perms = u.permissions ? [...u.permissions].sort() : null;
  return `${u.id}.${fingerprint(JSON.stringify([u.role, perms, !!u.owner, u.priceHistoryLimit ?? null]))}`;
}

/**
 * Never kept on a device: live-only paths (sync, login, pings, push) and admin-only money and people data (D-20: cost,
 * profit, cash drawer, ledgers, reports, partners, payroll, attendance, the activity log, the user list). The home page
 * (/dashboard) carries the drawer, customer debt and today's sales for report.view: offline it is built from the local copy.
 */
const NEVER = /^\/(sync|auth|pings|push|reports|cash|expenses|partners|bonuses|staff|employees|attendance|audit|users|suppliers|purchases|dashboard)(?=[/?]|$)|\/ledger(?=[/?]|$)/;

/** The device key for a cached page, or null when this page is not cached for this owner. */
export function pageCacheKey(owner: string, path: string): string | null {
  if (!owner || NEVER.test(path)) return null;
  return `${PAGE_CACHE_PREFIX}${owner}:${path}`;
}
export const PAGE_CACHE_PREFIX = "cache:";
