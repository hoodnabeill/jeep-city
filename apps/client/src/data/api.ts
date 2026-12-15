/**
 * The only door to the server. Screens call `api()` and the `useApi()` hook (hooks.ts), never fetch directly,
 * so the local copy and the outbox sit behind the same calls (local.ts, sync.ts).
 */
import { PAGE_CACHE_PREFIX, pageCacheKey, pageCacheOwner, uuidv7, type PageCacheUser } from "@jc/core";
import { enqueue, isCaughtUp, loadLocal, localGet, localWrite, pending, queueLabel, withWaitingCounts } from "./local";
import { kvDeletePrefix, kvGet, kvSet } from "./store";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

const REFRESH_KEY = "jc.refresh";
const DEVICE_KEY = "jc.device";

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } },
};

/** Stable id of this PC, sent with every request (numbering blocks, audit). */
export const deviceId = (() => {
  let id = store.get(DEVICE_KEY);
  if (!id) { id = `pc-${uuidv7().slice(-12)}`; store.set(DEVICE_KEY, id); }
  return id;
})();

/** What this copy of the app is, for the logins screen («كمبيوتر ويندوز (البرنامج)», «موبايل أندرويد (التطبيق)»...). */
const clientKind = (() => {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) return "windows";
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } }).Capacitor;
  if (cap?.isNativePlatform?.()) return cap.getPlatform?.() === "ios" ? "ios" : "android";
  return "web";
})();

let accessToken: string | null = null;
// shortcut: refresh token in localStorage; move to the OS keychain via Tauri in Phase 6 (D-60).
export const hasStoredSession = () => !!store.get(REFRESH_KEY);

export type Conn = "online" | "syncing" | "offline";
let conn: Conn = "online", inFlight = 0;
const connListeners = new Set<(c: Conn) => void>();
function setConn(c: Conn) { if (c !== conn) { conn = c; connListeners.forEach((f) => f(c)); } }
export const onConn = (f: (c: Conn) => void) => { connListeners.add(f); f(conn); return () => { connListeners.delete(f); }; };

const sessionListeners = new Set<() => void>();
export const onSessionEnded = (f: () => void) => { sessionListeners.add(f); return () => { sessionListeners.delete(f); }; };

/* ---------- Server addresses (D-88) ---------- */
// The web app talks to its own origin (/api). The Windows and phone apps have no origin of their own: they try the
// shop's LAN address first and fall back to the Cloudflare Tunnel address. Set per device, defaults from the build.
const SERVERS_KEY = "jc.servers";
const BUILT_IN = String(import.meta.env.VITE_SERVER_URLS || import.meta.env.VITE_API_URL || "/api").split(",").map((s) => s.trim()).filter(Boolean);
const DEFAULT_SERVERS = BUILT_IN.length ? BUILT_IN : ["/api"];
export const isAppShell = !!import.meta.env.VITE_APP_SHELL;
export function serverList(): string[] {
  // A list saved during testing that only points at temporary trycloudflare.com tunnels is stale: use the built-in addresses.
  try { const l = JSON.parse(store.get(SERVERS_KEY) ?? "null"); if (Array.isArray(l) && l.length && !l.every((s) => /trycloudflare\.com/.test(String(s)))) return l; } catch { /* default */ }
  return DEFAULT_SERVERS;
}
export const setServerList = (l: string[]) => { store.set(SERVERS_KEY, l.length ? JSON.stringify(l.map((s) => s.trim().replace(/\/+$/, ""))) : null); base = null; checkedAt = 0; };

// Which address to use is decided by a quick /health check (1.5 s), never by cutting off a real request: a change the
// server takes 4 s to save must not be aborted and sent again through the other address. The check repeats in the
// background every minute, so walking into or out of the shop switches address without making anyone wait.
let base: string | null = null, checkedAt = 0, checking: Promise<string | null> | null = null;
const answers = async (url: string) => {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 1500);
  try { return (await fetch(`${url}/health`, { signal: ctl.signal, cache: "no-store" })).ok; } catch { return false; } finally { clearTimeout(t); }
};
/** Check every address at once; the first in the list that answers wins (the shop LAN comes first). */
function recheck(): Promise<string | null> {
  checking ??= (async () => {
    const list = serverList();
    const ok = list.length === 1 ? [true] : await Promise.all(list.map(answers));
    const i = ok.findIndex(Boolean);
    base = i >= 0 ? list[i] : null; checkedAt = Date.now();
    return base;
  })().finally(() => { checking = null; });
  return checking;
}
async function pickBase(): Promise<string | null> {
  const list = serverList();
  if (list.length === 1) return list[0];
  if (base && list.includes(base)) { if (Date.now() - checkedAt > 60_000) void recheck(); return base; }
  return recheck();
}
export const apiBase = () => base ?? serverList()[0];
export const resolveApiBase = async () => (await pickBase()) ?? serverList()[0];
/** The live stream lost its address: check again before the next connect. */
export const forgetApiBase = () => { base = null; };

const OFFLINE = () => new ApiError(0, "offline", "لا يوجد اتصال بالخادم. هذا الإجراء يحتاج اتصالًا؛ حاول بعد عودة الإنترنت.");
async function rawFetch(path: string, init: RequestInit) {
  // One try on the chosen address. If the network fails (no answer at all), check again and try once on whatever
  // answers now. A slow answer is waited for, not cut off.
  for (let attempt = 0; attempt < 2; attempt++) {
    const b = attempt === 0 ? await pickBase() : await recheck();
    if (!b) break;
    try {
      const res = await fetch(b + path, init);
      // A gateway answers 502–504 when the API behind it is down: check again and try the other address.
      if (res.status >= 502 && res.status <= 504 && attempt === 0) { base = null; continue; }
      return res;
    } catch {
      base = null;
    }
  }
  setConn("offline");
  throw OFFLINE();
}

/** Who is logged in: queued writes carry it, and only that user's queue is sent. */
let currentUserId = "";
/**
 * Whose cached pages are read and written (the user and their permissions, @jc/core page-cache). Set before the screens of a
 * new user render: their first requests go out before SessionProvider's effects run. When it changes (login, logout, switch
 * user, permissions changed), every other user's cached pages and the in-memory ones are dropped from this device.
 */
let cacheOwner = "";
const ownerListeners = new Set<() => void>();
export const onCacheOwnerChange = (f: () => void) => { ownerListeners.add(f); return () => { ownerListeners.delete(f); }; };
/** Drop every cached page on this device (nobody is logged in). */
export const clearPageCache = () => kvDeletePrefix(PAGE_CACHE_PREFIX);
export function setApiUser(u: PageCacheUser | null) {
  currentUserId = u?.id ?? "";
  const owner = pageCacheOwner(u);
  if (owner === cacheOwner) return;
  cacheOwner = owner;
  inFlightGets.clear();
  ownerListeners.forEach((f) => f());
  void kvDeletePrefix(PAGE_CACHE_PREFIX, owner ? `${PAGE_CACHE_PREFIX}${owner}:` : undefined);
}
export const isOnline = () => conn !== "offline";
export const authHeaders = (): Record<string, string> => ({ ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), "x-device-id": deviceId });

let refreshing: Promise<boolean> | null = null;
/** Counts logins and logouts on this device: a refresh answer that arrives after one of them belongs to a login that is over. */
let sessionEpoch = 0;
export function refreshSession(): Promise<boolean> {
  const token = store.get(REFRESH_KEY);
  if (!token) return Promise.resolve(false);
  const epoch = sessionEpoch;
  if (refreshing) return refreshing;
  const p: Promise<boolean> = (async () => {
    const res = await rawFetch("/auth/refresh", { method: "POST", headers: { "content-type": "application/json", "x-client": clientKind }, body: JSON.stringify({ refreshToken: token }) });
    if (epoch !== sessionEpoch) return false; // logged out (or in again) meanwhile: never save the old login's token
    if (!res.ok) { store.set(REFRESH_KEY, null); accessToken = null; return false; }
    const b = await res.json();
    if (epoch !== sessionEpoch) return false;
    accessToken = b.accessToken; store.set(REFRESH_KEY, b.refreshToken);
    return true;
  })().finally(() => { if (refreshing === p) refreshing = null; });
  refreshing = p;
  return p;
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
// Which pages are kept for offline use: pageCacheKey (@jc/core). Pings never are: an old copy would keep an alert up that
// the person cannot close offline. Admin money and people pages never are either (D-20).

/** Identical GETs of one user in flight at the same moment (several parts of a screen asking for the same list) share one request. */
const inFlightGets = new Map<string, Promise<unknown>>();
async function sharedGet<T>(path: string, opts: { method?: Method; body?: unknown }): Promise<T> {
  if (path.startsWith("/sync")) return serverCall<T>(path, opts);
  const key = `${cacheOwner} ${path}`;
  let p = inFlightGets.get(key);
  if (!p) { p = serverCall<T>(path, opts).finally(() => { if (inFlightGets.get(key) === p) inFlightGets.delete(key); }); inFlightGets.set(key, p); }
  return structuredClone(await p) as T; // each caller gets its own copy to change
}

export async function api<T = unknown>(path: string, opts: { method?: Method; body?: unknown } = {}): Promise<T> {
  const method = opts.method ?? "GET";
  if (method === "GET") {
    // A work order with queued changes shows this PC's version until the queue is sent.
    if (/^\/work-orders\/[0-9a-f-]{36}$/.test(path)) { await loadLocal(); if (pending().length) { const local = localGet(path); if (local) return local as T; } }
    // Taken now: an answer for the user who asked must not be filed under whoever is logged in when it arrives.
    const cacheKey = pageCacheKey(cacheOwner, path);
    try {
      const r = await sharedGet<T>(path, opts);
      // A count sheet keeps this PC's waiting numbers until the queue is sent (the server has not got them yet).
      await loadLocal(); withWaitingCounts(path, r);
      if (cacheKey && cacheKey === pageCacheKey(cacheOwner, path)) void kvSet(cacheKey, r);
      return r;
    } catch (e) {
      // Offline, or a record created on this PC that the server has not received yet: answer from this PC.
      if (e instanceof ApiError && (e.status === 0 || e.status === 404)) {
        await loadLocal();
        // Offline during the first download: the copy is half filled («لا يوجد عملاء» would be a lie), so only the last
        // real answer from the server for this page may stand in.
        const fromCopy = e.status === 404 || isCaughtUp() ? localGet(path) : undefined;
        const local = fromCopy ?? (e.status === 0 && cacheKey ? withWaitingCounts(path, await kvGet(cacheKey)) : undefined);
        if (local !== undefined) return local as T;
      }
      throw e;
    }
  }
  const label = queueLabel(method, path, opts.body);
  if (label) {
    await loadLocal();
    // Keep order: while this user's older writes wait in the queue, newer ones queue behind them (another user's are sent only by him).
    if (!isOnline() || pending().some((m) => m.userId === currentUserId)) return queue<T>(method, path, opts.body, label);
    try {
      return await serverCall<T>(path, opts);
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) return queue<T>(method, path, opts.body, label);
      throw e;
    }
  }
  // An online-only write (approve a count, close the drawer...) reads what the server holds, so this user's waiting changes go first.
  if (flushHook && !/^\/(sync|auth|numbers|pings|push)/.test(path) && pending().some((m) => m.userId === currentUserId)) {
    await flushHook(); await flushHook(); // the second one sends what was added while the first was running
    if (isOnline() && pending().some((m) => m.userId === currentUserId)) throw new ApiError(409, "waiting", "فيه تغييرات على الجهاز لسه مترفعتش. استنى لحد ما تترفع وجرب تاني.");
  }
  try {
    return await serverCall<T>(path, opts);
  } catch (e) {
    // A write that is not kept on this device (open or close the drawer, start or approve a count, cancel a salary...).
    if (e instanceof ApiError && e.status === 0 && !path.startsWith("/auth")) throw new ApiError(0, "offline", "هذا التغيير يحتاج اتصالًا بالخادم.");
    throw e;
  }
}

/** sync.ts registers its flush here (it imports this file, so this file cannot import it back). */
let flushHook: (() => Promise<void>) | null = null;
export const setFlushHook = (f: (() => Promise<void>) | null) => { flushHook = f; };

/** What a screen shows when its write was kept on this device instead of reaching the server. */
export const QUEUED_MESSAGE = "اتحفظ على الجهاز، وهيترفع أول ما النت يرجع.";
export const isQueued = (r: unknown) => !!(r && typeof r === "object" && (r as { queued?: unknown }).queued);

/** Writes being queued right now, by method, path and form id: a double tap must not queue (or apply locally) twice. */
const queueing = new Map<string, Promise<unknown>>();
async function queue<T>(method: Method, path: string, body: unknown, label: string): Promise<T> {
  const formId = method === "POST" ? (body as { id?: unknown } | undefined)?.id : undefined;
  if (typeof formId !== "string") return queueOnce<T>(method, path, body, label);
  const key = `${method} ${path} ${formId}`;
  const running = queueing.get(key);
  if (running) return running as Promise<T>;
  // Already waiting in the outbox (a retry after a lost answer, a second tap): answer as queued, do not queue again.
  if (pending().some((m) => m.method === method && m.path === path && m.body?.id === formId)) return { id: formId, queued: true } as T;
  const p = queueOnce<T>(method, path, body, label).finally(() => queueing.delete(key));
  queueing.set(key, p);
  return p;
}

async function queueOnce<T>(method: Method, path: string, body: unknown, label: string): Promise<T> {
  const r = await localWrite(method, path, body, currentUserId, (p) => pageCacheKey(cacheOwner, p)).catch((e: Error & { status?: number; code?: string; details?: unknown }) => {
    throw new ApiError(e.status ?? 0, e.code ?? "offline", e.message, e.details);
  });
  await enqueue({ id: uuidv7(), method: r.method ?? method as Exclude<Method, "GET">, path: r.path ?? path, body: r.body, createdAt: new Date().toISOString(), userId: currentUserId, label });
  return r.result as T;
}

async function serverCall<T>(path: string, opts: { method?: Method; body?: unknown }): Promise<T> {
  const init = (): RequestInit => ({
    method: opts.method ?? "GET",
    headers: { ...(opts.body !== undefined ? { "content-type": "application/json" } : {}), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}), "x-device-id": deviceId, "x-client": clientKind },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  inFlight++; if (opts.method && opts.method !== "GET") setConn("syncing");
  // A request of a login that ended while it was on the way (switch user) is never sent again with the next user's login:
  // the previous user's queued changes stay theirs, and the next user is not logged out by its refusal.
  const epoch = sessionEpoch;
  try {
    let res = await rawFetch(path, init());
    if (res.status === 401 && path !== "/auth/login" && epoch === sessionEpoch && (await refreshSession())) res = await rawFetch(path, init());
    setConn("online");
    const body = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 401 && path !== "/auth/login" && epoch === sessionEpoch) sessionListeners.forEach((f) => f());
      const e = body?.error;
      throw new ApiError(res.status, e?.code ?? "error", e?.message ?? "حدث خطأ غير متوقع. حاول مرة أخرى.", e?.details);
    }
    return body as T;
  } finally {
    if (--inFlight === 0 && conn === "syncing") setConn("online");
  }
}

export type LoginResult = { user: { id: string; name: string; username: string; role: "admin" | "engineer" } };
/**
 * The key the server gave this device for each account at its last login there. Sent with the next login, it lets this
 * device past the account's wrong-password ceiling when strangers are guessing from many addresses. Kept on logout.
 */
const devKeyName = (username: string) => `jc.devkey.${username.trim().toLowerCase()}`;
/**
 * Logins this device let go of while the server was out of reach (logout or switch user with no connection): the next login
 * here hands them to the server to end, so they do not stay live for 30 days and keep sending that user's notifications here.
 */
const ENDED_KEY = "jc.endedLogins";
const endedLogins = (): string[] => {
  try { const l = JSON.parse(store.get(ENDED_KEY) ?? "[]"); return Array.isArray(l) ? l.filter((x): x is string => typeof x === "string" && x.length >= 20 && x.length <= 200) : []; } catch { return []; }
};
const setEndedLogins = (l: string[]) => store.set(ENDED_KEY, l.length ? JSON.stringify(l.slice(-5)) : null);
export async function login(username: string, password: string): Promise<LoginResult> {
  const deviceKey = store.get(devKeyName(username)) ?? undefined;
  // A login still saved here (another tab, or #/login opened while logged in) is replaced by this one: end it too.
  const prev = store.get(REFRESH_KEY);
  const ending = [...new Set([...endedLogins(), ...(prev && prev.length >= 20 && prev.length <= 200 ? [prev] : [])])].slice(-5);
  const r = await api<LoginResult & { accessToken: string; refreshToken: string; deviceKey?: string }>("/auth/login", { method: "POST", body: { username, password, deviceId, deviceKey, ...(ending.length ? { endRefreshTokens: ending } : {}) } });
  sessionEpoch++; refreshing = null;
  setEndedLogins(endedLogins().filter((x) => !ending.includes(x)));
  accessToken = r.accessToken; store.set(REFRESH_KEY, r.refreshToken);
  if (r.deviceKey) store.set(devKeyName(username), r.deviceKey);
  return { user: r.user };
}
/**
 * Ends the login on this device at once and never waits on the network (a slow server must not keep the session open).
 * The server is told in the background; until it confirms, the token stays on the list the next login here hands over,
 * so a call that never arrives (no connection, app closed) still ends it. A refresh in flight cannot bring it back (refreshSession).
 */
export function logout() {
  const t = store.get(REFRESH_KEY);
  if (t) setEndedLogins([...endedLogins().filter((x) => x !== t), t]);
  sessionEpoch++; refreshing = null;
  store.set(REFRESH_KEY, null); accessToken = null;
  if (t) void sendEndedLogins();
}

/**
 * Ends on the server the logins waiting on the list, one by one, oldest first. Run at logout, at app start and whenever the
 * server answers again after a cut, so a login let go of offline does not stay live (and its token readable on this PC)
 * until the next login here. A token stays on the list until the server took it.
 */
let endingLogins: Promise<void> | null = null;
function sendEndedLogins(): Promise<void> {
  return (endingLogins ??= (async () => {
    try {
      for (let t = endedLogins()[0]; t; t = endedLogins()[0]) {
        const res = await rawFetch("/auth/logout", { method: "POST", headers: { "content-type": "application/json", "x-device-id": deviceId, "x-client": clientKind }, body: JSON.stringify({ refreshToken: t }) });
        if (!res.ok && res.status !== 400) break; // server trouble or too many requests: try again on the next reconnect
        setEndedLogins(endedLogins().filter((x) => x !== t)); // ended, or a token the server will never take
      }
    } catch { /* no connection: kept for the next reconnect or login */ } finally { endingLogins = null; }
  })());
}
if (typeof window !== "undefined") {
  connListeners.add((c) => { if (c === "online" && endedLogins().length) void sendEndedLogins(); });
  window.addEventListener("online", () => { if (endedLogins().length) void sendEndedLogins(); });
  if (endedLogins().length) void sendEndedLogins();
}

const RECENT_KEY = "jc.recentUsers";
export type RecentUser = { username: string; name: string; role: "admin" | "engineer" };
export const recentUsers = (): RecentUser[] => { try { return JSON.parse(store.get(RECENT_KEY) ?? "[]"); } catch { return []; } };
export function rememberUser(u: RecentUser) {
  store.set(RECENT_KEY, JSON.stringify([u, ...recentUsers().filter((x) => x.username !== u.username)].slice(0, 6)));
}
