/**
 * Which Web Push addresses the server will call. A subscription comes from the browser, but any logged-in user can
 * send any address, and the server POSTs to it on every ping: without this check that reaches hosts on the shop LAN or
 * the Docker network. Only the browsers' own push services, over https on the normal port, are allowed:
 * Chrome, Android, Opera, Samsung (FCM), Firefox (Mozilla autopush), Safari and iPhone (Apple), Edge (Windows WNS).
 *
 * web-push opens the connection with Node's old url.parse(), which reads some addresses differently from new URL():
 * it ends the host at characters like ; ' { } ` " and strips tabs, so "https://127.0.0.1;.push.apple.com/x" looks like
 * Apple here but connects to 127.0.0.1. So the raw text itself must have a plain host (letters, digits, - and dots)
 * right after "https://", ended by "/", and only printable ASCII after it with no backslash. Both parsers then agree.
 */
const EXACT = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
const SUFFIXES = [".push.apple.com", ".notify.windows.com"];
const PLAIN = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/[\x21-\x5b\x5d-\x7e]*$/i;

export function isPushEndpoint(endpoint: string): boolean {
  const m = PLAIN.exec(endpoint);
  if (!m) return false;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  const host = m[1].toLowerCase();
  if (u.protocol !== "https:" || u.port !== "" || u.username || u.password || u.hostname !== host) return false;
  return EXACT.has(host) || SUFFIXES.some((s) => host.endsWith(s));
}
