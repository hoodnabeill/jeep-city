/**
 * Sync (PLAN §5). The server is the source of truth.
 *  - pull:   rows changed after a cursor (`server_seq`), filtered for what a PC may keep (never cost, cash or ledgers, D-20;
 *            item selling prices only for a user who may bill, seesBillPrice; no statement amounts for a user with a price limit).
 *            Each table follows the switch of the screen that shows it online (pullScope in @jc/core): a user who may not
 *            open customers, jobs or items online gets none of them here. The cursor is the same for every user.
 *  - push:   writes queued on a PC while offline, replayed IN ORDER through the normal API (same validation,
 *            permissions and audit), each exactly once thanks to its mutation id.
 *  - events: Server-Sent Events: "something changed up to seq N"; the PC then pulls and refreshes its screens.
 */
import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import type { OutgoingHttpHeaders, ServerResponse } from "node:http";
import { z } from "zod";
import { can, offlineLabel, priceHistoryLimit, pullScope, seesBillPrice, USER_PUBLIC_FIELDS, type PermissionHolder } from "@jc/core";
import { actorOf, REPLAY_SECRET } from "../auth/auth";
import { trackStream, untrackStream } from "../auth/live";
import type { Db } from "../db/client";
import {
  customers, docLines, estimateApprovals, intakeMarks, items, itemVariants, odometerReadings, packageLines, paymentMethods, payments, plateTypes,
  servicePackages, settings, statements, stockLevels, syncMutations, technicians, users, vehicles, workOrders, workOrderTechnicians,
} from "../db/schema";

type Row = Record<string, unknown>;
type PullTable = { name: string; table: any; map?: (r: Row) => Row };
const omit = (r: Row, ...keys: string[]) => Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k)));

const PULL: PullTable[] = [
  { name: "users", table: users, map: (r) => omit(r, "passwordHash") },
  { name: "technicians", table: technicians },
  { name: "settings", table: settings },
  { name: "customers", table: customers, map: (r) => omit(r, "openingBalancePt") },
  { name: "vehicles", table: vehicles },
  { name: "odometerReadings", table: odometerReadings },
  { name: "items", table: items },
  { name: "itemVariants", table: itemVariants },
  { name: "stockLevels", table: stockLevels, map: (r) => omit(r, "avgCostPt") },
  { name: "servicePackages", table: servicePackages },
  { name: "packageLines", table: packageLines },
  { name: "workOrders", table: workOrders },
  { name: "docLines", table: docLines },
  { name: "intakeMarks", table: intakeMarks },
  { name: "estimateApprovals", table: estimateApprovals },
  { name: "statements", table: statements },
  { name: "payments", table: payments },
];

export async function currentSeq(db: Db): Promise<number> {
  const r = (await db.execute(sql`select last_value, is_called from change_seq`)) as unknown as { rows: { last_value: string; is_called: boolean }[] };
  return r.rows[0].is_called ? Number(r.rows[0].last_value) : 0;
}

/*
 * Commit-safe cursor (S6, C1). server_seq is taken when a row is written, not when its transaction commits, so a pull can
 * see seq N+1 while a transaction holding N is still open; a cursor past N would skip that row for good. Every seq is
 * taken after its transaction has an id (next_server_seq, migration 0026). A mark is (seq, xid) read in that order, where
 * `xid` is a NEW transaction id handed out (and committed) after the seq was read: every transaction holding a seq up to
 * `seq` has an id below `xid`. Once the oldest transaction still running at a pull is at or above a mark's `xid`, all of
 * them have ended, so that pull sees every row up to the mark's `seq`.
 * Not pg_snapshot_xmax: that is one past the latest COMPLETED id, so a transaction still open can hold exactly that id
 * and be in neither the snapshot's xmin nor its running list. Taking a fresh id and committing it moves «latest
 * completed» past every older id, so each one still open shows in later snapshots (review of C1).
 */
export type SeqMark = { seq: number; xid: bigint };
const MAX_MARKS = 512;
const marksOf = new WeakMap<object, SeqMark[]>();

/** Remember where the sequence is now (each pull and each «something changed» event takes one). */
export async function markSeq(db: Db): Promise<SeqMark> {
  const seq = await currentSeq(db);
  // Its own statement, after the seq read and outside any transaction, so it commits before this mark is ever used.
  const r = (await db.execute(sql`select pg_current_xact_id()::text as xid`)) as unknown as { rows: { xid: string }[] };
  const mark = { seq, xid: BigInt(r.rows[0].xid) };
  const list = marksOf.get(db) ?? [];
  list.push(mark);
  if (list.length > MAX_MARKS) list.splice(0, list.length - MAX_MARKS);
  marksOf.set(db, list);
  return mark;
}

/**
 * The highest seq a pull whose oldest running transaction is `xmin` may hand out as its cursor (never below `since`).
 * Marks older than the one used are dropped from `marks`: a later pull never needs them.
 */
export function safeSeq(marks: SeqMark[], xmin: bigint, since: number): number {
  let best = since, at = -1;
  marks.forEach((m, i) => { if (m.xid <= xmin && m.seq >= best) { best = m.seq; at = i; } });
  if (at > 0) marks.splice(0, at);
  return best;
}

/** Rows changed after `since`, at most `limit` per table; the cursor never skips a row of a table that hit its limit. */
export async function pull(db: Db, who: PermissionHolder & { priceHistoryLimit?: number | null }, since: number, limit = 2000) {
  await markSeq(db); // before the snapshot below
  // One snapshot for every table, so the cursor is judged against exactly what this pull read.
  return db.transaction((tx) => pullIn(db, tx, who, since, limit), { isolationLevel: "repeatable read", accessMode: "read only" });
}

async function pullIn(db: Db, tx: Db, who: PermissionHolder & { priceHistoryLimit?: number | null }, since: number, limit: number) {
  const snap = (await tx.execute(sql`select pg_snapshot_xmin(pg_current_snapshot())::text as xmin`)) as unknown as { rows: { xmin: string }[] };
  const safe = safeSeq(marksOf.get(db) ?? [], BigInt(snap.rows[0].xmin), since);
  const raw: Record<string, Row[]> = {};
  let cursor = Infinity, more = false;
  for (const t of PULL) {
    const rows: Row[] = await tx.select().from(t.table).where(gt(t.table.serverSeq, since)).orderBy(t.table.serverSeq).limit(limit + 1);
    if (rows.length > limit) { more = true; rows.length = limit; cursor = Math.min(cursor, Number(rows[limit - 1].serverSeq)); }
    raw[t.name] = rows;
  }
  // A transaction still open holds a number below the next page: stop here, the next event or pull carries on.
  if (more && safe < cursor) { cursor = safe; more = false; }
  if (!more) cursor = Math.min(cursor, safe);
  // Rows past the cursor were left for later (held back): the device's copy is not complete yet, even with nothing more to page.
  const held = !more && PULL.some((t) => raw[t.name].some((r) => Number(r.serverSeq) > cursor));
  const out: Record<string, Row[]> = {};
  // Filtered after the cursor is fixed, so who pulls never changes where the next pull starts.
  const scope = pullScope(who);
  for (const t of PULL) out[t.name] = scope.includes(t.name) ? raw[t.name].filter((r) => Number(r.serverSeq) <= cursor).map((r) => (t.map ? t.map(r) : r)) : [];
  if (!scope.includes("users.full")) out.users = out.users.map((r) => Object.fromEntries(USER_PUBLIC_FIELDS.filter((k) => k in r).map((k) => [k, r[k]])));
  if (!scope.includes("customers.internalNotes")) out.customers = out.customers.map((r) => omit(r, "internalNotes"));
  if (!seesBillPrice(who)) {
    out.itemVariants = out.itemVariants.map((r) => omit(r, "sellPricePt"));
    out.estimateApprovals = out.estimateApprovals.map((r) => omit(r, "oldPt", "newPt")); // the job online shows them as null
  }
  // Old prices (phase L): a user with a price limit keeps no statement amounts on the device; online the server applies N.
  if (!can(who, "item.view")) out.stockLevels = []; // no stock on a device whose user cannot see the stock
  if (priceHistoryLimit(who) !== null || !seesBillPrice(who)) {
    out.statements = out.statements.map((r) => omit(r, "amountDuePt", "totals", "discounts"));
    out.payments = out.payments.map((r) => omit(r, "amountPt", "reference")); // as GET /statements/:id: no amount, no InstaPay reference
    out.docLines = out.docLines.map((r) => (r.statementId || !seesBillPrice(who) ? omit(r, "unitPricePt") : r));
    if (!seesBillPrice(who)) out.workOrders = out.workOrders.map((r) => omit(r, "estimatePt"));
  }
  // Technicians of a work order live in a link table; send them on the work order row.
  const woIds = out.workOrders.map((w) => w.id as string);
  const links = woIds.length ? await tx.select().from(workOrderTechnicians).where(inArray(workOrderTechnicians.workOrderId, woIds)) : [];
  out.workOrders = out.workOrders.map((w) => ({ ...w, technicianIds: links.filter((l) => l.workOrderId === w.id).map((l) => l.technicianId) }));
  out.paymentMethods = await tx.select().from(paymentMethods).orderBy(paymentMethods.sort); // tiny, always whole
  out.plateTypes = await tx.select().from(plateTypes).orderBy(plateTypes.sort);
  const [id] = await tx.select({ value: settings.value }).from(settings).where(eq(settings.key, "system.dbId"));
  return { dbId: id?.value as string | undefined, cursor, more, held, scope, rows: out };
}

/**
 * Replayed: every write a device keeps offline (offlineLabel, the one list in @jc/core, H11), and on top of it these, matched
 * against `METHOD path`. Money and stock writes carry a body id (repeat.ts); PUT and PATCH set absolute values.
 */
const REPLAYABLE = [
  /^\S+ \/work-orders(\/|$)/, /^\S+ \/statements(\/|$)/, /^\S+ \/customers(\/|$)/, /^\S+ \/vehicles(\/|$)/, /^\S+ \/direct-sales$/,
  /^PUT \/stock-counts\/[^/]+\/lines$/, /^POST \/stock-counts\/[^/]+\/scan$/,
  /^POST \/stock\/adjust$/, /^POST \/purchases$/, /^POST \/purchase-returns$/, /^POST \/items$/, /^PATCH \/items\/[^/]+$/,
  /^POST \/suppliers\/[^/]+\/(payments|old-invoices)$/, /^POST \/cash\/movements$/, /^POST \/expenses$/, /^POST \/staff\/(entries|salaries)$/,
  /^PUT \/attendance$/,
];
type Mut = { method: string; path: string; body?: unknown };
// A rename is the only user change allowed offline (offlineLabel); role, permissions, password and active need the server.
const replayable = (m: Mut) => offlineLabel(m.method, m.path, m.body) !== undefined || REPLAYABLE.some((r) => r.test(`${m.method} ${m.path}`));
/** A claim left with no result (the server died mid-write) is taken over after this long. */
const STALE_MS = 2 * 60_000;
// Safe to run again: a body id makes it a repeat (repeat.ts), and PUT, PATCH and DELETE set absolute values.
const safeAgain = (m: Mut) => m.method !== "POST" || typeof (m.body as { id?: unknown } | undefined)?.id === "string";
const Mutation = z.object({
  id: z.uuid(),
  method: z.enum(["POST", "PATCH", "PUT", "DELETE"]),
  path: z.string().max(300).regex(/^\/[A-Za-z0-9\-/]*$/),
  body: z.unknown().optional(),
  createdAt: z.iso.datetime().optional(),
});
const Push = z.object({ mutations: z.array(Mutation).min(1).max(200) });
export type PushResult = { id: string; status: "ok" | "rejected" | "retry"; httpStatus: number; body: unknown };
// Not stored, so the PC tries again: the server or the session had a temporary problem.
const RETRYABLE = (code: number) => code === 401 || code === 429 || code >= 500;

/** Open event streams and whose they are, so a ping reaches only its person. */
const streams = new Map<ServerResponse, string>();
let pending: NodeJS.Timeout | null = null;
function announce(db: Db) {
  if (!streams.size || pending) return;
  pending = setTimeout(async () => {
    pending = null;
    const seq = await markSeq(db).then((m) => m.seq, () => null);
    if (seq !== null) for (const s of streams.keys()) s.write(`event: seq\ndata: ${seq}\n\n`);
  }, 250);
}

/** Send one event to every open stream of one user (their PCs and phones). Returns how many streams got it. */
export function tellUser(userId: string, event: string, data: unknown) {
  let n = 0;
  for (const [s, id] of streams) if (id === userId) { s.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); n++; }
  return n;
}

export function syncRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  app.get("/sync/pull", { preHandler: auth }, async (req) => {
    const q = z.object({ since: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(5000).default(2000) }).parse(req.query);
    return pull(db, actorOf(req), q.since, q.limit);
  });

  app.post("/sync/push", { preHandler: auth }, async (req) => {
    const { mutations } = Push.parse(req.body);
    const actor = actorOf(req);
    const results: PushResult[] = [];
    // Claim the mutation id first so two pushes of the same queue can never run it twice.
    const claim = async (id: string) => (await db.insert(syncMutations).values({ mutationId: id, deviceId: actor.deviceId ?? null, userId: actor.id, result: null }).onConflictDoNothing().returning()).length > 0;
    // A «retry» stops the batch: the rest stay waiting, unclaimed and in order, so a later write never runs before an earlier one.
    const stop = (from: number) => { for (const m of mutations.slice(from)) results.push({ id: m.id, status: "retry", httpStatus: 409, body: null }); };
    for (const [i, m] of mutations.entries()) {
      if (!(await claim(m.id))) {
        const [prev] = await db.select().from(syncMutations).where(eq(syncMutations.mutationId, m.id));
        if (prev?.userId !== actor.id) { results.push({ id: m.id, status: "rejected", httpStatus: 409, body: { error: { code: "foreign_mutation", message: "هذا التغيير يخص مستخدمًا آخر." } } }); continue; }
        if (prev.result) { results.push(prev.result as PushResult); continue; }
        const stale = prev.at.getTime() < Date.now() - STALE_MS;
        if (stale && !safeAgain(m)) {
          const result: PushResult = { id: m.id, status: "rejected", httpStatus: 409, body: { error: { code: "unknown_outcome", message: "مش معروف إذا كان التغيير ده اتسجّل. راجعه على الشاشة قبل ما تعمله تاني." } } };
          await db.update(syncMutations).set({ result }).where(and(eq(syncMutations.mutationId, m.id), isNull(syncMutations.result)));
          results.push(result);
          continue;
        }
        if (stale) await db.delete(syncMutations).where(and(eq(syncMutations.mutationId, m.id), isNull(syncMutations.result), lt(syncMutations.at, new Date(Date.now() - STALE_MS))));
        // Not stale: another push is running it now.
        if (!stale || !(await claim(m.id))) { stop(i); break; }
      }
      let result: PushResult;
      if (!replayable(m)) {
        result = { id: m.id, status: "rejected", httpStatus: 403, body: { error: { code: "not_replayable", message: "هذا التغيير يحتاج اتصالًا بالخادم ولا يُحفظ أثناء الانقطاع." } } };
      } else {
        const res = await app.inject({
          method: m.method, url: m.path, payload: m.body as object | undefined,
          headers: { authorization: req.headers.authorization ?? "", "x-device-id": actor.deviceId ?? "", "x-sync-replay": REPLAY_SECRET },
        });
        const body = res.body ? (() => { try { return res.json(); } catch { return null; } })() : null;
        result = { id: m.id, status: res.statusCode < 400 ? "ok" : RETRYABLE(res.statusCode) ? "retry" : "rejected", httpStatus: res.statusCode, body };
      }
      if (result.status === "retry") {
        await db.delete(syncMutations).where(and(eq(syncMutations.mutationId, m.id), eq(syncMutations.userId, actor.id)));
        results.push(result);
        stop(i + 1);
        break;
      }
      await db.update(syncMutations).set({ result }).where(eq(syncMutations.mutationId, m.id));
      results.push(result);
    }
    return { results, cursor: await currentSeq(db) };
  });

  app.get("/sync/events", { preHandler: auth }, async (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { ...(reply.getHeaders() as OutgoingHttpHeaders), "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write(`event: seq\ndata: ${await currentSeq(db)}\n\n`);
    streams.set(res, actorOf(req).id);
    trackStream(res, actorOf(req).sid);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.raw.on("close", () => { clearInterval(ping); streams.delete(res); untrackStream(res); });
  });

  // Every successful write tells the connected PCs (debounced: one message for a burst of writes).
  app.addHook("onResponse", async (req, reply) => {
    if (req.method !== "GET" && reply.statusCode < 400 && !req.url.startsWith("/auth")) announce(db);
  });
}
