/**
 * Which Web Push addresses the server will call. A subscription comes from the browser, but any logged-in user can
 * send any address, and the server POSTs to it on every ping: without this check that reaches hosts on the shop LAN or
 * the Docker network. Only the browsers' own push services, over https on the normal port, are allowed:
 * Chrome, Android, Opera, Samsung (FCM), Firefox (Mozilla autopush), Safari and iPhone (Apple), Edge (Windows WNS).
 */
const EXACT = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
const SUFFIXES = [".push.apple.com", ".notify.windows.com"];

export function isPushEndpoint(endpoint: string): boolean {
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== "https:" || u.port !== "" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return EXACT.has(host) || SUFFIXES.some((s) => host.endsWith(s));
}
