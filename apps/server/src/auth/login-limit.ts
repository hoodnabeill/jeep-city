/**
 * Wrong-password limits for /auth/login (all per minute, in memory: one API process).
 *
 * - per account + address (`max`): one source cannot keep guessing one account;
 * - per address (`max * 4`) across accounts: one source cannot spray a password over every username;
 * - per account (`max * 3`) across addresses: many addresses cannot guess one account fast. Looser than the first, so one
 *   address alone never trips it; a device that logged in to this account before (and was not logged out from the logins
 *   screen, flagged stolen or cut off by a password change) skips it, so strangers cannot lock the real user out.
 *
 * IPv6 addresses are counted per subnet (a phone network hands out a whole block to one customer).
 *
 * Every try is counted before the password is checked (parallel guesses count too); a good login takes its try back
 * and clears that address's count for the account.
 */
import { normalizeIP } from "@fastify/rate-limit";

export type LoginLimiter = ReturnType<typeof loginLimiter>;

export function loginLimiter(max: number, windowMs = 60_000) {
  const hits = new Map<string, { n: number; until: number }>();
  const prune = (now: number) => { if (hits.size > 20_000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k); };
  const count = (key: string, now = Date.now()) => {
    const h = hits.get(key);
    return h && h.until > now ? h.n : 0;
  };
  const add = (key: string, d: number, now = Date.now()) => {
    const h = hits.get(key);
    if (!h || h.until <= now) { if (d > 0) hits.set(key, { n: d, until: now + windowMs }); return; }
    h.n = Math.max(0, h.n + d);
  };
  const keys = (username: string, addr: string) => {
    const ip = addr ? normalizeIP(addr) : "";
    return { pair: `p:${username}|${ip}`, ip: `i:${ip}`, user: `u:${username}` };
  };

  return {
    /** Counts a try from this address; false when this address is over its limits (no password check then). */
    tryFrom(username: string, ip: string): boolean {
      const now = Date.now();
      prune(now);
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
    /** A good login: gives back its tries and clears this address's wrong ones for the account. */
    succeeded(username: string, ip: string, countedOnAccount: boolean) {
      const k = keys(username, ip);
      hits.delete(k.pair);
      add(k.ip, -1);
      if (countedOnAccount) add(k.user, -1);
    },
  };
}
