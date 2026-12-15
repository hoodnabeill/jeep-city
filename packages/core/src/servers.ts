/**
 * Which server addresses the Windows and phone apps may use (D-91, S7a). Passwords and login tokens travel with every
 * request, so an address must be https, the web app's own /api, or this same machine. Plain http to another device
 * (the old http://192.168.1.24 shop address) is never used: anyone on the same Wi-Fi could read it.
 */

export const SERVER_ADDRESS_MSG = "العنوان لازم يبدأ بـ https:// عشان كلمة السر متتبعتش مكشوفة.";

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

export function isSafeServer(url: string): boolean {
  const s = String(url ?? "").trim();
  if (s.startsWith("/")) return !s.startsWith("//"); // same origin as the page; "//host" would be another device
  let u: URL;
  try { u = new URL(s); } catch { return false; }
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && LOOPBACK.test(u.hostname);
}

/**
 * The addresses to try, in order. A list saved on the device wins unless it holds an unsafe address (a device that
 * saved the old plain-http shop address goes back to the built-in https ones) or only temporary trycloudflare.com
 * tunnels left from testing. Unsafe built-in addresses (an old build variable) are left out.
 */
export function appServers(saved: unknown, builtIn: string[]): string[] {
  if (Array.isArray(saved) && saved.length && saved.every((s) => typeof s === "string" && isSafeServer(s))
    && !saved.every((s) => /trycloudflare\.com/.test(s))) return saved as string[];
  const safe = builtIn.filter(isSafeServer);
  return safe.length ? safe : ["/api"];
}
