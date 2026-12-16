/**
 * Sync engine of this PC: pull changes into the local copy, send the outbox, listen for live changes,
 * keep a reserve of work-order numbers. Started after login, stopped at logout.
 */
import { useEffect, useState } from "react";
import { api, authHeaders, forgetApiBase, isOnline, onConn, refreshSession, resolveApiBase, setFlushHook } from "./api";
import { invalidateAll } from "./hooks";
import { adoptDb, blockLeft, failures, getCursor, isCaughtUp, loadLocal, mergePull, onLocalChange, pending, setBlock, setDataScope, setPriceScope, settle, type Failed, type Mutation } from "./local";

let running = false, userId = "", billPrice = true, allHistory = true, phones = true, stock = true;
let flushTimer: ReturnType<typeof setInterval> | null = null;
let stream: AbortController | null = null;
/** Each start of the live stream gets its own number: a loop of an earlier start (asleep in its 4 s wait) ends instead of running twice (C5). */
let generation = 0;
/** The newest change number the server announced, and the timer that pulls again while the cursor is held below it. */
let announced = 0, repull: ReturnType<typeof setTimeout> | null = null;
let offConn: (() => void) | null = null, offLocal: (() => void) | null = null;
let pulling: Promise<void> | null = null, flushing: Promise<void> | null = null;

export function pullNow() {
  pulling ??= (async () => {
    try {
      for (let i = 0; i < 50; i++) {
        const since = getCursor();
        const r = await api<{ dbId?: string; cursor: number; more: boolean; held?: boolean; scope?: string[]; rows: Record<string, Record<string, unknown>[]> }>(`/sync/pull?since=${since}`);
        if (await adoptDb(r.dbId)) { invalidateAll(); continue; }
        // This user may keep more than the copy holds (another user synced it): download again from 0.
        if (await setDataScope(r.scope)) { invalidateAll(); continue; }
        // Another tab moved the shared copy on meanwhile: pull again from where it is now.
        // `held`: the server kept rows back (a transaction still open, C1): not complete yet; catchUp pulls again shortly.
        if (!(await mergePull(r.rows, r.cursor, !r.more && !r.held, since))) continue;
        if (!r.more || r.held) break;
      }
    } catch { /* offline: try again on the next event or timer */ } finally { pulling = null; }
  })();
  return pulling;
}

/**
 * Send this user's queued writes, oldest first. Rejections move to the failures list with the server's Arabic message.
 * The server stops at the first «retry»: that one and every change after it (missing or «retry» in the results) stay waiting, in order.
 */
export const flush = (): Promise<void> => flushRun(false);
function flushRun(wait: boolean): Promise<void> {
  if (!running) return Promise.resolve();
  return flushing ??= sendAlone(wait).finally(() => { flushing = null; }); // callers get the run in progress
}
/**
 * One tab sends a user's queue at a time (the outbox is shared by the tabs, C3). A tab that finds it taken leaves it to that
 * one, unless it must wait (an online-only write goes after the queue: api.ts).
 */
function sendAlone(wait: boolean): Promise<void> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks) return sendBatch();
  return locks.request(`jc-flush:${userId}`, { ifAvailable: !wait }, (lock) => (lock ? sendBatch() : undefined));
}
async function sendBatch() {
  const batch = pending().filter((m) => m.userId === userId).slice(0, 50);
  if (!batch.length) return;
  try {
    const r = await api<{ results: { id: string; status: "ok" | "rejected" | "retry"; httpStatus?: number; body: { error?: { message?: string } } | null }[] }>("/sync/push", {
      method: "POST", body: { mutations: batch.map(({ id, method, path, body, createdAt }) => ({ id, method, path, body, createdAt })) },
    });
    const done = r.results.filter((x) => x.status === "ok").map((x) => x.id);
    const rejected = r.results.filter((x) => x.status === "rejected").map((x) => ({ id: x.id, message: x.body?.error?.message ?? "رفض الخادم هذا التغيير." }));
    // Only a server error counts as a try; 401, 429 and the changes left behind a stop (409) do not.
    const serverFailed = r.results.filter((x) => x.status === "retry" && (x.httpStatus ?? 0) >= 500).map((x) => x.id);
    await settle(done, rejected, serverFailed);
    if (done.length || rejected.length) { await pullNow(); invalidateAll(); }
  } catch { /* still offline */ }
  if (pending().some((m) => m.userId === userId) && isOnline()) setTimeout(flush, 1500);
}

let reserving: Promise<void> | null = null;
/** One reservation at a time: parallel calls would each take 20 numbers and leave gaps. */
function ensureNumbers() {
  if (blockLeft() >= 5) return Promise.resolve();
  reserving ??= (async () => {
    try {
      const b = await api<{ from: number; to: number }>("/numbers/blocks", { method: "POST", body: { series: "work_order", size: 20 } });
      await setBlock(b.from, b.to);
    } catch { /* offline or not allowed */ } finally { reserving = null; }
  })();
  return reserving;
}

/**
 * Pull and refresh what is on screen. The server holds the cursor below a change still being saved (a transaction open,
 * C1): while the copy is behind what was announced, look again shortly.
 */
async function catchUp() {
  await pullNow(); invalidateAll();
  if (running && isOnline() && getCursor() < announced && !repull) repull = setTimeout(() => { repull = null; if (running) void catchUp(); }, 3000);
}

/** Live changes: the server says "changed up to N"; pull and refresh what is on screen. */
async function listen() {
  const gen = ++generation;
  const live = () => running && gen === generation;
  while (live()) {
    const ctl = new AbortController();
    stream = ctl;
    try {
      const res = await fetch(`${await resolveApiBase()}/sync/events`, { headers: authHeaders(), signal: ctl.signal });
      if (res.status === 401) { await refreshSession().catch(() => false); throw new Error("auth"); }
      if (!res.ok || !res.body) throw new Error(String(res.status));
      const reader = res.body.getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += new TextDecoder().decode(value);
        let m: RegExpExecArray | null;
        while ((m = /event: (\w+)\ndata: ([^\n]*)\n\n/.exec(buf))) {
          buf = buf.slice(m.index + m[0].length);
          // A ping for this user (started, repeated or ended): PingAlert reloads its list.
          if (m[1] === "ping") { window.dispatchEvent(new Event("jc:ping")); continue; }
          if (m[1] === "seq") announced = Number(m[2]);
          if (m[1] === "seq" && Number(m[2]) > getCursor()) await catchUp();
        }
      }
    } catch (e) {
      if (!live() || (e as Error).name === "AbortError") return;
      forgetApiBase();
    } finally {
      if (stream === ctl) stream = null;
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
}

export async function startSync(id: string, seesBillPrice: boolean, seesAllHistory = true, seesPhones = true, seesStock = true) {
  if (running && userId === id && billPrice === seesBillPrice && allHistory === seesAllHistory && phones === seesPhones && stock === seesStock) return;
  stopSync();
  running = true; userId = id; billPrice = seesBillPrice; allHistory = seesAllHistory; phones = seesPhones; stock = seesStock;
  await loadLocal();
  await pulling; // a pull of the previous user must not land after the price cleanup
  await setPriceScope(seesBillPrice, seesAllHistory, seesPhones, seesStock);
  setFlushHook(() => flushRun(true));
  offConn = onConn((c) => { if (c === "online") { void flush(); void ensureNumbers(); } });
  offLocal = onLocalChange(() => { if (isOnline()) void flush(); });
  flushTimer = setInterval(() => { void flush(); if (!isOnline()) void pullNow(); }, 15_000);
  await pullNow();
  void ensureNumbers();
  void flush();
  void listen();
}

export function stopSync() {
  running = false;
  generation++; // a loop asleep in its 4 s wait ends when it wakes, even if sync starts again meanwhile
  stream?.abort(); stream = null; setFlushHook(null);
  if (repull) { clearTimeout(repull); repull = null; }
  announced = 0;
  if (flushTimer) clearInterval(flushTimer);
  offConn?.(); offLocal?.();
  offConn = offLocal = null;
}

/** The waiting changes (every user on this device) and the failures, for the top bar. */
export function useSyncState() {
  const [s, setS] = useState({ pending: 0, waiting: [] as Mutation[], failed: [] as Failed[], downloading: false });
  useEffect(() => {
    const f = () => setS({ pending: pending().length, waiting: [...pending()], failed: [...failures()], downloading: !isCaughtUp() });
    void loadLocal().then(f);
    return onLocalChange(f);
  }, []);
  return s;
}

