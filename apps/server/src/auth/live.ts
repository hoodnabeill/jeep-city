/**
 * Open live-update streams (/sync/events) by the session row that opened them, so ending a login closes its stream at
 * once instead of when it next reconnects. Its own file: sync.ts registers, auth.ts closes, and neither imports the other.
 */
import type { ServerResponse } from "node:http";

const bySid = new Map<ServerResponse, string>();
export const trackStream = (res: ServerResponse, sid: string | undefined) => { if (sid) bySid.set(res, sid); };
export const untrackStream = (res: ServerResponse) => { bySid.delete(res); };
/** Close every stream opened by one of these session rows (all rows of the ended logins). */
export function closeStreams(sids: Set<string>) {
  for (const [res, sid] of bySid) if (sids.has(sid)) { bySid.delete(res); res.end(); }
}
