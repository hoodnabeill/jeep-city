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
let offConn: (() => void) | null = null, offLocal: (() => void) | null = null;
let pulling: Promise<void> | null = null, flushing: Promise<void> | null = null;

export function pullNow() {
  pulling ??= (async () => {
    try {
      for (let i = 0; i < 50; i++) {
        const r = await api<{ dbId?: string; cursor: number; more: boolean; scope?: string[]; rows: Record<string, Record<string, unknown>[]> }>(`/sync/pull?since=${getCursor()}`);
        if (await adoptDb(r.dbId)) { invalidateAll(); continue; }
        // This user may keep more than the copy holds (another user synced it): download again from 0.
        if (await setDataScope(r.scope)) { invalidateAll(); continue; }
        await mergePull(r.rows, r.cursor, !r.more);
        if (!r.more) break;
      }
    } catch { /* offline: try again on the next event or timer */ } finally { pulling = null; }
  })();
  return pulling;
}

/**
 * Send this user's queued writes, oldest first. Rejections move to the failures list with the server's Arabic message.
 * The server stops at the first «retry»: that one and every change after it (missing or «retry» in the results) stay waiting, in order.
 */
export function flush(): Promise<void> {
  if (!running) return Promise.resolve();
  return flushing ??= sendBatch().finally(() => { flushing = null; }); // callers get the run in progress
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

/** Live changes: the server says "changed up to N"; pull and refresh what is on screen. */
async function listen() {
  while (running) {
    stream = new AbortController();
    try {
      const res = await fetch(`${await resolveApiBase()}/sync/events`, { headers: authHeaders(), signal: stream.signal });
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
          if (m[1] === "seq" && Number(m[2]) > getCursor()) { await pullNow(); invalidateAll(); }
        }
      }
    } catch (e) {
      if (!running || (e as Error).name === "AbortError") return;
      forgetApiBase();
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
  setFlushHook(flush);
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
  stream?.abort(); stream = null; setFlushHook(null);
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

