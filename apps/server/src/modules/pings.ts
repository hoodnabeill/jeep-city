/**
 * Pings (التنبيهات): someone with ping.send asks a staff member to do a job, for example register the car they just took
 * in. The server repeats the notification every few minutes until the person taps «تمام», the sender stops it, the job is
 * seen done (register_car: the person opened a work order after the ping), or max_sends is reached.
 *
 * Delivery: the person's open apps get an SSE "ping" event (in-app alert with sound), and every browser or home-screen
 * app (iPhone, iOS 16.4+) that allowed notifications gets a Web Push, which shows even when the app is closed.
 * VAPID keys are made on first use and kept in FILES_DIR/vapid.json (the files volume), never in settings, which sync.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import webpush from "web-push";
import { z } from "zod";
import { uuidv7 } from "@jc/core";
import { audit } from "../audit";
import { actorOf, requirePerm } from "../auth/auth";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { pings, pushSubscriptions, users, workOrders } from "../db/schema";
import { AppError, notFound } from "../errors";
import { Id } from "../http";
import { isPushEndpoint } from "./push-endpoint";
import { tellUser } from "./sync";

export const PING_TEXT = { register_car: "سجّل العربية اللي استلمتها على السيستم دلوقتي." } as const;
type Ping = typeof pings.$inferSelect;
type Sub = typeof pushSubscriptions.$inferSelect;
export type PushPayload = { title: string; body: string; tag: string; url: string };

/** Who sends Web Push; tests swap it. Resolves to the HTTP status of the push service. */
let pushSender = async (sub: Sub, payload: PushPayload, keys: { publicKey: string; privateKey: string }) => {
  const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
    TTL: 600, urgency: "high", topic: payload.tag.slice(0, 32).replace(/[^A-Za-z0-9_-]/g, ""),
    vapidDetails: { subject: "https://github.com/hoodnabeill/jeep-city", ...keys },
  });
  return r.statusCode;
};
export const setPushSender = (f: typeof pushSender) => { pushSender = f; };

let vapid: Promise<{ publicKey: string; privateKey: string }> | null = null;
function vapidKeys(cfg: Config) {
  vapid ??= (async () => {
    const file = join(cfg.filesDir, "vapid.json");
    try { return JSON.parse(await readFile(file, "utf8")); } catch { /* first use */ }
    const keys = webpush.generateVAPIDKeys();
    await mkdir(cfg.filesDir, { recursive: true });
    await writeFile(file, JSON.stringify(keys), { mode: 0o600 });
    return keys;
  })();
  return vapid;
}

const nameOf = async (db: Db, id: string) => (await db.select({ n: users.displayName }).from(users).where(eq(users.id, id)))[0]?.n ?? "";

/** One send: SSE to the person's open apps, Web Push to each of their devices. Dead subscriptions are removed. */
async function send(db: Db, cfg: Config, p: Ping, now = new Date()) {
  await db.update(pings).set({ sentCount: sql`${pings.sentCount} + 1`, lastSentAt: now }).where(eq(pings.id, p.id));
  const from = await nameOf(db, p.fromUserId);
  tellUser(p.toUserId, "ping", { id: p.id });
  const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, p.toUserId));
  if (!subs.length) return;
  const keys = await vapidKeys(cfg);
  const payload: PushPayload = { title: p.kind === "payment_confirm" ? `تأكيد استلام · من ${from}` : `تنبيه من ${from}`, body: p.message, tag: `ping-${p.id}`, url: p.kind === "register_car" ? "/#/intake" : "/#/" };
  await Promise.all(subs.map(async (s) => {
    // Saved before endpoints were checked, or put in by hand: never called, just removed.
    if (!isPushEndpoint(s.endpoint)) { await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id)); return; }
    const status = await pushSender(s, payload, keys).catch((e: { statusCode?: number }) => e.statusCode ?? 0);
    if (status === 404 || status === 410) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
  }));
}

const end = (db: Db, id: string, reason: "acked" | "stopped" | "done" | "expired") =>
  db.update(pings).set({ endedAt: new Date(), endReason: reason }).where(and(eq(pings.id, id), isNull(pings.endedAt)));

/** The timer's work: end pings whose job is done or that ran out, send the ones that are due. */
export async function runDuePings(db: Db, cfg: Config, now = new Date()) {
  const open = await db.select().from(pings).where(isNull(pings.endedAt));
  for (const p of open) {
    if (p.kind === "register_car") {
      const [wo] = await db.select({ id: workOrders.id }).from(workOrders)
        .where(and(or(eq(workOrders.receptionUserId, p.toUserId), eq(workOrders.createdBy, p.toUserId)), gt(workOrders.createdAt, p.createdAt))).limit(1);
      if (wo) { await end(db, p.id, "done"); tellUser(p.toUserId, "ping", { id: p.id }); continue; }
    }
    if (p.sentCount >= p.maxSends) { await end(db, p.id, "expired"); continue; }
    if (!p.lastSentAt || now.getTime() - p.lastSentAt.getTime() >= p.everyMin * 60_000 - 5_000) await send(db, cfg, p, now);
  }
}

const NewPing = z.object({
  toUserId: z.uuid(),
  kind: z.enum(["register_car", "custom"]),
  message: z.string().trim().max(200).optional(),
  everyMin: z.number().int().min(1).max(30).default(2),
  maxSends: z.number().int().min(1).max(60).default(30),
});
const Subscribe = z.object({ endpoint: z.url().max(1000), keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }) });

export function pingRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler, cfg: Config) {
  app.get("/push/key", { preHandler: auth }, async () => ({ publicKey: (await vapidKeys(cfg)).publicKey }));

  /** This device's push address now belongs to the logged-in user (a shared phone moves with the login). */
  app.post("/push/subscribe", { preHandler: auth }, async (req) => {
    const b = Subscribe.parse(req.body);
    if (!isPushEndpoint(b.endpoint)) throw new AppError(422, "push_endpoint", "عنوان الإشعارات ده مش من خدمة إشعارات معروفة.");
    const a = actorOf(req);
    await db.insert(pushSubscriptions).values({ id: uuidv7(), userId: a.id, endpoint: b.endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth, deviceId: a.deviceId ?? null })
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId: a.id, p256dh: b.keys.p256dh, auth: b.keys.auth, deviceId: a.deviceId ?? null } });
    return { ok: true };
  });
  app.post("/push/unsubscribe", { preHandler: auth }, async (req) => {
    const b = z.object({ endpoint: z.string().max(1000) }).parse(req.body);
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, b.endpoint), eq(pushSubscriptions.userId, actorOf(req).id)));
    return { ok: true };
  });

  app.post("/pings", { preHandler: [auth, requirePerm("ping.send")] }, async (req) => {
    const b = NewPing.parse(req.body);
    const a = actorOf(req);
    const [to] = await db.select({ id: users.id, active: users.active }).from(users).where(eq(users.id, b.toUserId));
    if (!to || !to.active) throw notFound("المستخدم");
    const message = b.kind === "custom" ? b.message : b.message || PING_TEXT.register_car;
    if (!message) throw new AppError(422, "message_required", "اكتب الرسالة اللي توصله.");
    const [p] = await db.insert(pings).values({ id: uuidv7(), fromUserId: a.id, toUserId: b.toUserId, kind: b.kind, message, everyMin: b.everyMin, maxSends: b.maxSends }).returning();
    await audit(db, a, "ping.send", "ping", p.id, null, { toUserId: b.toUserId, kind: b.kind, message, everyMin: b.everyMin });
    await send(db, cfg, p);
    const devices = (await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, b.toUserId))).length;
    return { id: p.id, pushDevices: devices };
  });

  /** For the sender: pings still running and the last day's ended ones, with names and whether the person can get push. */
  /** The InstaPay checks (payment_confirm) are the owners' control over money paid to staff: only an owner lists them. */
  app.get("/pings", { preHandler: [auth, requirePerm("ping.send")] }, async (req) => {
    const since = new Date(Date.now() - 864e5);
    const rows = await db.select().from(pings).where(and(or(isNull(pings.endedAt), gt(pings.endedAt, since)), actorOf(req).owner ? undefined : ne(pings.kind, "payment_confirm")))
      .orderBy(desc(pings.createdAt)).limit(100);
    const ids = [...new Set(rows.flatMap((r) => [r.fromUserId, r.toUserId]))];
    const names = ids.length ? await db.select({ id: users.id, n: users.displayName }).from(users).where(inArray(users.id, ids)) : [];
    const subs = await db.select({ userId: pushSubscriptions.userId, n: sql<number>`count(*)::int` }).from(pushSubscriptions).groupBy(pushSubscriptions.userId);
    const nm = (id: string) => names.find((x) => x.id === id)?.n ?? "";
    const people = await db.select({ id: users.id, name: users.displayName, role: users.role }).from(users).where(and(eq(users.active, true), isNull(users.archivedAt))).orderBy(users.displayName);
    return {
      pings: rows.map((r) => ({ ...r, fromName: nm(r.fromUserId), toName: nm(r.toUserId) })),
      pushDevices: Object.fromEntries(subs.map((s) => [s.userId, s.n])),
      people,
    };
  });

  /** For the person: their pings that are still running. */
  app.get("/pings/mine", { preHandler: auth }, async (req) => {
    const rows = await db.select().from(pings).where(and(eq(pings.toUserId, actorOf(req).id), isNull(pings.endedAt))).orderBy(desc(pings.createdAt));
    return Promise.all(rows.map(async (r) => ({ id: r.id, kind: r.kind, message: r.message, refId: r.refId, createdAt: r.createdAt, sentCount: r.sentCount, fromName: await nameOf(db, r.fromUserId) })));
  });

  app.post("/pings/:id/ack", { preHandler: auth }, async (req) => {
    const { id } = Id.parse(req.params);
    const [p] = await db.select().from(pings).where(eq(pings.id, id));
    if (!p || p.toUserId !== actorOf(req).id) throw notFound("التنبيه");
    await end(db, id, "acked");
    return { ok: true };
  });

  app.post("/pings/:id/stop", { preHandler: [auth, requirePerm("ping.send")] }, async (req) => {
    const { id } = Id.parse(req.params);
    const [p] = await db.select().from(pings).where(eq(pings.id, id));
    if (!p) throw notFound("التنبيه");
    // Only the receiver answers an InstaPay check; stopping it is for an owner, so nobody can silence it before it is answered.
    if (p.kind === "payment_confirm" && !actorOf(req).owner) throw new AppError(403, "owners_only", "سؤال «وصلك التحويل؟» بيوقفه المالك بس.");
    await end(db, id, "stopped");
    tellUser(p.toUserId, "ping", { id });
    return { ok: true };
  });

  // shortcut: one timer in this process; a second API replica would send each ping twice. Fine for the one shop server.
  let timer: NodeJS.Timeout | null = null;
  app.addHook("onReady", async () => { timer = setInterval(() => { runDuePings(db, cfg).catch((e) => app.log.error(e)); }, 20_000); timer.unref(); });
  app.addHook("onClose", async () => { if (timer) clearInterval(timer); });
}
