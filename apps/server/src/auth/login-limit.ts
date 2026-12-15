/**
 * Wrong-password limits for /auth/login (all per minute, in memory: one API process).
 *
 * - per account + address (`max`): one source cannot keep guessing one account;
 * - per address (`max * 4`) across accounts: one source cannot spray a password over every username;
 * - per account (`max * 3`) across addresses: many addresses cannot guess one account fast. Looser than the first, so one
 *   address alone never trips it; a device that logged in to this account before skips it (it shows the device key the
 *   server gave it then, and that login was not ended from the logins screen, flagged stolen or cut off by a password
 *   change), so strangers cannot lock the real user out.
 *
 * IPv6 addresses are counted per subnet (a phone network hands out a whole block to one customer).
 *
 * Every try is counted before the password is checked (parallel guesses count too); a good login takes its try back
 * and clears that address's count for the account.
 *
 * At most CAP counts are kept: past that the oldest window is forgotten first (a flood of addresses cannot eat memory).
 */
import { normalizeIP } from "@fastify/rate-limit";

export type LoginLimiter = ReturnType<typeof loginLimiter>;

export function loginLimiter(max: number, windowMs = 60_000, cap = 50_000) {
  // Insertion order = window start (a new window re-inserts its key), so the first key is always the oldest.
  const hits = new Map<string, { n: number; until: number }>();
  const count = (key: string, now = Date.now()) => {
    const h = hits.get(key);
    return h && h.until > now ? h.n : 0;
  };
  const add = (key: string, d: number, now = Date.now()) => {
    const h = hits.get(key);
    if (!h || h.until <= now) {
      hits.delete(key);
      if (d > 0) {
        hits.set(key, { n: d, until: now + windowMs });
        if (hits.size > cap) hits.delete(hits.keys().next().value!);
      }
      return;
    }
    // A count given all the way back is dropped, so tries that were refunded leave nothing behind to fill the cap with.
    if (h.n + d <= 0) hits.delete(key);
    else h.n += d;
  };
  const keys = (username: string, addr: string) => {
    const ip = addr ? normalizeIP(addr) : "";
    return { pair: `p:${username}|${ip}`, ip: `i:${ip}`, user: `u:${username}` };
  };

  return {
    /** Counts a try from this address; false when this address is over its limits (no password check then). */
    tryFrom(username: string, ip: string): boolean {
      const now = Date.now();
      const k = keys(username, ip);
      if (count(k.pair, now) >= max || count(k.ip, now) >= max * 4) return false;
      add(k.pair, 1, now); add(k.ip, 1, now);
      return true;
    },
    /** Counts a try against the account from any address; false when the account is over its ceiling. */
    tryAccount(username: string): boolean {
      const key = keys(username, "").user;
      if (count(key) >= max * 3) return false;
      add(key, 1);
      return true;
    },
    /** The account refused a try tryFrom let through: give this address its tries back (the ceiling is not its doing). */
    refund(username: string, ip: string) {
      const k = keys(username, ip);
      add(k.pair, -1); add(k.ip, -1);
    },
    /** How many counts are kept (tests). */
    get size() { return hits.size; },
    /** A good login: gives back its tries and clears this address's wrong ones for the account. */
    succeeded(username: string, ip: string, countedOnAccount: boolean) {
      const k = keys(username, ip);
      hits.delete(k.pair);
      add(k.ip, -1);
      if (countedOnAccount) add(k.user, -1);
    },
  };
}
