import { createContext, useContext, useEffect, useRef, useState, type AnchorHTMLAttributes, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { api, ApiError, clearPageCache, hasStoredSession, isOnline, login, logout, onConn, onSessionEnded, refreshSession, rememberUser, setApiUser, type Conn } from "./data/api";
import { pending } from "./data/local";
import { flush, startSync, stopSync } from "./data/sync";
import { onInvalidate } from "./data/hooks";
import { can, priceHistoryLimit, seesBillPrice, type Action } from "@jc/core";

/* ---------- Hash router (the app runs from a file in Tauri, so hash URLs) ---------- */
export function useHashPath() {
  const [path, setPath] = useState(() => location.hash.slice(1) || "/");
  useEffect(() => {
    // Each page remembers where it was scrolled, so Back lands on the same row; a new page starts at the top.
    const scrolls = new Map<string, number>();
    let current = location.hash.slice(1) || "/";
    let back = false;
    const onPop = () => { back = true; };
    const f = () => {
      scrolls.set(current, window.scrollY);
      const next = location.hash.slice(1) || "/";
      const y = back ? scrolls.get(next) ?? 0 : 0;
      back = false; current = next;
      // The list may still be loading: keep trying for up to 1.5 s until the page is tall enough to land on the old spot.
      const restore = (tries = 0) => {
        if (current !== next) return;
        if (document.documentElement.scrollHeight - innerHeight >= y || tries >= 30) window.scrollTo(0, y);
        else setTimeout(() => restore(tries + 1), 50);
      };
      const apply = () => { setPath(next); requestAnimationFrame(() => restore()); };
      // A short cross-fade between pages where the browser supports it (and the user did not ask for less motion).
      const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready?: Promise<void>; finished?: Promise<void> } | undefined };
      if (doc.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const vt = doc.startViewTransition(() => flushSync(apply));
        vt?.ready?.catch(() => {}); vt?.finished?.catch(() => {}); // a newer navigation skips the older transition: benign
      }
      else apply();
    };
    addEventListener("popstate", onPop);
    addEventListener("hashchange", f);
    return () => { removeEventListener("popstate", onPop); removeEventListener("hashchange", f); };
  }, []);
  return path;
}
export const go = (to: string) => { location.hash = to; };
export const queryParam = (name: string) => new URLSearchParams(location.hash.split("?")[1] ?? "").get(name);
export function match(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split("/"), b = path.split("?")[0].split("/");
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(":")) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}
export function Link({ to, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  return <a href={`#${to}`} {...rest} />;
}

export type SessionUser = { id: string; name: string; username: string; role: "admin" | "engineer"; permissions?: string[] | null; owner?: boolean; mustChangePassword?: boolean; priceHistoryLimit?: number | null; title?: string | null };
/** The user whose session «تبديل المستخدم» just ended, and how many of their changes still wait on this device. */
export type Switched = { name: string; waiting: number };
type Session = {
  user: SessionUser | null; ready: boolean; sync: Conn; switched: Switched | null;
  /** The name of the user whose session is being locked right now (their last changes are being sent): no screen of theirs shows. */
  locking: string | null;
  signIn: (u: string, p: string) => Promise<void>; signOut: () => Promise<void>; switchUser: () => Promise<void>; reload: () => Promise<void>;
};
const SessionCtx = createContext<Session>(null!);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(!hasStoredSession());
  const [sync, setSync] = useState<Conn>("online");
  const [switched, setSwitched] = useState<Switched | null>(null);
  const [locking, setLocking] = useState<string | null>(null);
  const current = useRef(user);
  // The api layer learns the user before the screens render: their first requests read and write only this user's cached pages.
  // Saved for an offline start with the same rights, so it finds this user's cached pages (they are filed by user and rights).
  const setUser = (u: SessionUser | null) => {
    current.current = u; setApiUser(u); setUserState(u);
    if (u && !u.mustChangePassword) saveLastUser(u);
  };
  useEffect(() => onConn(setSync), []);
  useEffect(() => onSessionEnded(() => setUser(null)), []);
  // Permissions changed by an admin on another PC apply here live: menus and buttons follow without a reload.
  useEffect(() => onInvalidate(() => {
    if (!hasStoredSession()) return;
    api<SessionUser>("/auth/me").then((u) => { const prev = current.current; if (prev && prev.id === u.id && JSON.stringify(prev) !== JSON.stringify(u)) setUser(u); }).catch(() => {});
  }), []);
  useEffect(() => {
    // The app was closed while a session was being locked: finish the lock, never reopen that session.
    if (localStorage.getItem(LOCKING)) { logout(); localStorage.removeItem(LAST_USER); localStorage.removeItem(LOCKING); }
    // Nobody logged in: no page of an earlier user stays on this device (a logout cut short by closing the app).
    if (!hasStoredSession()) { void clearPageCache(); setReady(true); return; }
    refreshSession()
      .then((ok) => (ok ? api<SessionUser>("/auth/me").then(setUser) : undefined))
      // Started without a connection: keep working as the last user of this PC; writes queue (D-21).
      .catch((e) => { if (e instanceof ApiError && e.status === 0) setUser(lastUser()); })
      .finally(() => setReady(true));
  }, []);
  const billPrice = seesBillPrice(user);
  // Old prices (phase L): a user with a price limit keeps no statement amounts on this device.
  const allHistory = priceHistoryLimit(user) === null;
  const phones = !user || can(user, "customer.viewPhone"), stock = !user || can(user, "item.view");
  useEffect(() => {
    // Nothing syncs until a temporary password is replaced (the server refuses it anyway).
    if (user && !user.mustChangePassword) { void startSync(user.id, billPrice, allHistory, phones, stock); } else stopSync();
  }, [user?.id, billPrice, allHistory, phones, stock, user?.mustChangePassword]);
  const signIn = async (u: string, p: string) => {
    const r = await login(u, p);
    rememberUser({ username: r.user.username, name: r.user.name, role: r.user.role });
    setSwitched(null);
    setUser(r.user);
  };
  /**
   * Logout and «تبديل المستخدم» both end the session for real: the server ends the login (or the next login here does, when
   * there is no connection), the token leaves this device, and the cached pages go with it. This user's screens are hidden
   * at once; their waiting changes are sent first while there is a connection (5 s at most); what is left stays on this
   * device under their name and goes out at their next login here (the top bar keeps showing it with their name).
   * Nothing here waits on the server past those 5 s: a slow connection must not keep the session open.
   */
  const endSession = async (): Promise<Switched | null> => {
    const prev = current.current;
    if (prev) {
      setLocking(prev.name);
      try { localStorage.setItem(LOCKING, "1"); } catch { /* private mode */ }
      if (isOnline()) await Promise.race([flush().then(flush), new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
    }
    logout();
    localStorage.removeItem(LAST_USER);
    setUser(null);
    setLocking(null);
    localStorage.removeItem(LOCKING);
    return prev ? { name: prev.name, waiting: pending().filter((m) => m.userId === prev.id).length } : null;
  };
  const signOut = async () => { await endSession(); };
  // The login page shows at once, while the last changes are sent: Back or a typed address shows it too (App checks `locking`).
  const switchUser = async () => { go("/login?switch=1"); setSwitched(await endSession()); };
  const reload = async () => { setUser(await api<SessionUser>("/auth/me")); };
  return <SessionCtx.Provider value={{ user, ready, sync, switched, locking, signIn, signOut, switchUser, reload }}>{children}</SessionCtx.Provider>;
}
const LAST_USER = "jc.lastUser";
/** Set while a session is being locked (its last changes are being sent), so closing the app then does not leave it open. */
const LOCKING = "jc.locking";
const saveLastUser = (u: SessionUser) => { try { localStorage.setItem(LAST_USER, JSON.stringify(u)); } catch { /* private mode */ } };
const lastUser = (): SessionUser | null => { try { return JSON.parse(localStorage.getItem(LAST_USER) ?? "null"); } catch { return null; } };
export const useSession = () => useContext(SessionCtx);
/** Hides controls only; the server checks every request. */
export const useCan = (action: Action) => can(useSession().user, action);


export function useHotkey(key: string, fn: (e: KeyboardEvent) => void, deps: unknown[] = []) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // e.code, not only e.key: on an Arabic keyboard layout Ctrl+K reports e.key "ن".
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === key || e.code === `Key${key.toUpperCase()}`)) { e.preventDefault(); fn(e); }
    };
    addEventListener("keydown", h);
    return () => removeEventListener("keydown", h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/* ---------- Small per-user memory on this device (filters, recent pages, form drafts) ---------- */
const memKey = (userId: string | undefined, name: string) => `jc.${name}.${userId ?? "anon"}`;
export function readMem<T>(userId: string | undefined, name: string, fallback: T): T {
  try { const v = localStorage.getItem(memKey(userId, name)); return v === null ? fallback : (JSON.parse(v) as T); } catch { return fallback; }
}
export function writeMem(userId: string | undefined, name: string, value: unknown) {
  try { if (value === undefined) localStorage.removeItem(memKey(userId, name)); else localStorage.setItem(memKey(userId, name), JSON.stringify(value)); } catch { /* private mode or full */ }
}
/** useState that this user's next visit to the screen starts from (tabs and filters, never dates). */
export function useRemembered<T>(name: string, initial: T) {
  const userId = useSession().user?.id;
  const [v, setV] = useState<T>(() => readMem(userId, `filter.${name}`, initial));
  const set = (next: T) => { setV(next); writeMem(userId, `filter.${name}`, next); };
  return [v, set] as const;
}

export type Recent = { to: string; title: string; sub?: string };
/** Remember a page this user opened, newest first, for the search palette. */
export function useRecordRecent(entry: Recent | null) {
  const userId = useSession().user?.id;
  useEffect(() => {
    if (!entry) return;
    const list = readMem<Recent[]>(userId, "recent", []).filter((r) => r.to !== entry.to);
    writeMem(userId, "recent", [entry, ...list].slice(0, 8));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, entry?.to, entry?.title, entry?.sub]);
}

/** Copy text. navigator.clipboard needs https or localhost; the shop PCs use plain http, so fall back to execCommand. */
export async function copyText(text: string): Promise<boolean> {
  try { if (navigator.clipboard && isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall back */ }
  const t = document.createElement("textarea");
  t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
  document.body.appendChild(t); t.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  t.remove();
  return ok;
}

/* ---------- Screen size (per device) ---------- */
// The Windows app starts at 110% (its text read small on shop screens); browsers and phones at 100%. Any device can change it.
export const UI_SCALES = [100, 110, 125, 140] as const;
const isWindowsApp = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const uiScale = (): number => { try { const v = Number(localStorage.getItem("jc.uiScale")); if (UI_SCALES.includes(v as never)) return v; } catch { /* default */ } return isWindowsApp() ? 110 : 100; };
export const applyUiScale = (v = uiScale()) => { document.documentElement.style.zoom = String(v / 100); };
export const setUiScale = (v: number) => { try { localStorage.setItem("jc.uiScale", String(v)); } catch { /* private mode */ } applyUiScale(v); };

/* ---------- Light / dark (per device) ---------- */
// «تلقائي» follows the system. index.html sets data-theme before the first paint; applyTheme also keeps the browser bar and the phone status bar in step.
export const THEMES = [["auto", "تلقائي"], ["light", "فاتح"], ["dark", "غامق"]] as const;
export type Theme = (typeof THEMES)[number][0];
const darkQuery = typeof window !== "undefined" ? matchMedia("(prefers-color-scheme: dark)") : null;
export const theme = (): Theme => { try { const v = localStorage.getItem("jc.theme"); if (v === "light" || v === "dark") return v; } catch { /* default */ } return "auto"; };
export const applyTheme = (t = theme()) => {
  const dark = t === "dark" || (t === "auto" && !!darkQuery?.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#1A1915" : "#FFFFFF"); // = --surface
};
export const setTheme = (t: Theme) => { try { if (t === "auto") localStorage.removeItem("jc.theme"); else localStorage.setItem("jc.theme", t); } catch { /* private mode */ } applyTheme(t); };
darkQuery?.addEventListener("change", () => { if (theme() === "auto") applyTheme(); });

/** True while focus is in a text field or a dialog is open: single-key shortcuts must not fire then. */
export const typingOrDialog = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null;
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) || !!document.querySelector("dialog[open]");
};

export function since(iso: string, now = Date.now()) {
  const h = Math.round((now - Date.parse(iso)) / 36e5);
  if (h < 1) return "منذ قليل";
  if (h < 24) return h === 1 ? "منذ ساعة" : h === 2 ? "منذ ساعتين" : h <= 10 ? `منذ ${h} ساعات` : `منذ ${h} ساعة`;
  const d = Math.floor(h / 24);
  return d === 1 ? "منذ يوم" : d === 2 ? "منذ يومين" : d <= 10 ? `منذ ${d} أيام` : `منذ ${d} يومًا`;
}
export const daysIn = (iso: string, now = Date.now()) => Math.floor((now - Date.parse(iso)) / 864e5);
