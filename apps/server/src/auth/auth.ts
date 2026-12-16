import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { can, deniedMessage, uuidv7, type Action, type Role } from "@jc/core";
import { audit, type Actor } from "../audit";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { auditLog, pushSubscriptions, sessions, users } from "../db/schema";
import { closeStreams } from "./live";
import { loginLimiter } from "./login-limit";
import { AppError } from "../errors";

/** Only the sync push handler knows this, so only its internal replays can claim to be offline writes. */
export const REPLAY_SECRET = randomBytes(24).toString("hex");

export const hashPassword = (pw: string) => hash(pw); // @node-rs/argon2 defaults to argon2id
export const verifyPassword = (stored: string, pw: string) => verify(stored, pw).catch(() => false);
/** Checked when there is no such user, so a wrong username takes as long as a wrong password (no guessing names). */
let dummyHash: Promise<string> | undefined;
const noUserHash = () => (dummyHash ??= hashPassword(randomBytes(24).toString("hex")));

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Where a login is used from, kept on its session rows for the logins screen. */
type Origin = { ip: string; userAgent: string | null; client: string | null };
const CLIENTS = new Set(["windows", "android", "ios", "web"]);
const originOf = (req: FastifyRequest): Origin => {
  const client = String(req.headers["x-client"] ?? "");
  return { ip: req.ip, userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300) || null, client: CLIENTS.has(client) ? client : null };
};

async function issueTokens(db: Db, cfg: Config, user: { id: string; role: Role }, deviceId: string | null, origin: Origin, familyId = uuidv7()) {
  const refreshToken = randomBytes(32).toString("base64url");
  const sid = uuidv7();
  await db.insert(sessions).values({
    id: sid, userId: user.id, deviceId, familyId, tokenHash: sha256(refreshToken),
    expiresAt: new Date(Date.now() + cfg.refreshTtlDays * 864e5), ip: origin.ip, userAgent: origin.userAgent, client: origin.client,
  });
  const accessToken = await new SignJWT({ role: user.role, sid })
    .setProtectedHeader({ alg: "HS256" }).setSubject(user.id).setIssuedAt().setExpirationTime(`${cfg.accessTtlSec}s`)
    .sign(cfg.jwtSecret);
  return { accessToken, refreshToken, expiresIn: cfg.accessTtlSec };
}

/** The only routes a user who must change their password can reach. */
const PASSWORD_FREE = new Set(["/auth/me", "/auth/change-password"]);

const SESSION_ENDED = () => new AppError(401, "session_ended", "انتهت الجلسة. سجّل الدخول مرة أخرى.");

declare module "fastify" {
  interface FastifyRequest { actor?: Actor }
}

export function actorOf(req: FastifyRequest): Actor {
  if (!req.actor) throw SESSION_ENDED();
  return req.actor;
}

export function authenticate(db: Db, cfg: Config) {
  return async (req: FastifyRequest) => {
    const h = req.headers.authorization;
    if (!h?.startsWith("Bearer ")) throw new AppError(401, "not_logged_in", "سجّل الدخول أولًا.");
    let sub: string, role: Role, sid: string | undefined;
    try {
      const { payload } = await jwtVerify(h.slice(7), cfg.jwtSecret, { algorithms: ["HS256"] });
      sub = payload.sub!; role = payload.role as Role; sid = payload.sid as string | undefined;
    } catch {
      throw SESSION_ENDED();
    }
    // Role, permissions and active flag come from the database, never only from the token.
    const [u] = await db.select({ id: users.id, role: users.role, permissions: users.permissions, active: users.active, isOwner: users.isOwner, mustChangePassword: users.mustChangePassword, priceHistoryLimit: users.priceHistoryLimit }).from(users).where(eq(users.id, sub));
    if (!u || !u.active) throw SESSION_ENDED();
    // A login ended from another device (logins screen), by logout or by a password change stops at once, not when its
    // 15-minute token runs out. Checked per login (family), not per row: a refresh replaces the row the token names.
    if (sid && !(await familyLive(db, sid))) throw SESSION_ENDED();
    // A password an admin typed (or one from before the owners release) must be replaced before anything else works.
    if (u.mustChangePassword && !PASSWORD_FREE.has(req.routeOptions.url ?? "")) throw new AppError(403, "password_change_required", "غيّر كلمة المرور الأول عشان تكمل.");
    req.actor = { id: u.id, role: u.role ?? role, permissions: u.permissions, owner: u.isOwner, priceHistoryLimit: u.priceHistoryLimit, sid, deviceId: (req.headers["x-device-id"] as string) ?? null, ip: req.ip, offline: req.headers["x-sync-replay"] === REPLAY_SECRET };
  };
}

/** Does the login this session row belongs to still have a live, unexpired row? */
async function familyLive(db: Db, sid: string): Promise<boolean> {
  const r = (await db.execute(sql`select 1 from sessions s join sessions l on l.family_id = s.family_id
    where s.id = ${sid} and l.revoked_at is null and l.expires_at > now() limit 1`)) as unknown as { rows: unknown[] };
  return r.rows.length > 0;
}

/**
 * A device's pass past the per-account login ceiling, given to it at each good login. Device ids are no secret (every
 * synced row carries the one that wrote it), so the pass is a server-made key only that device was given: HMAC of the
 * account and device under a key derived from the server secret. Nothing is stored; ending the device's login takes the
 * pass away (deviceTrusted), and a new server secret takes every pass away.
 */
const deviceKeys = (cfg: Config) => {
  const k = createHmac("sha256", cfg.jwtSecret).update("jc login device keys v1").digest();
  const make = (userId: string, deviceId: string) => createHmac("sha256", k).update(`${userId}\0${deviceId}`).digest("base64url");
  return {
    make,
    ok(userId: string, deviceId: string, key: string) {
      const a = Buffer.from(key), b = Buffer.from(make(userId, deviceId));
      return a.length === b.length && timingSafeEqual(a, b);
    },
  };
};

/** The device's latest login to this account: true unless it was ended remotely, as stolen, or by a password change. */
async function deviceTrusted(db: Db, userId: string, deviceId: string): Promise<boolean> {
  const r = (await db.execute(sql`select bool_and(coalesce(revoked_reason, '') not in ('remote', 'reuse', 'password')) as ok
    from sessions where family_id = (select family_id from sessions where user_id = ${userId} and device_id = ${deviceId} order by created_at desc limit 1)`)) as unknown as { rows: { ok: boolean | null }[] };
  return r.rows[0]?.ok === true;
}

/**
 * After logins were ended on purpose: their open live-update streams close, and a device the user is no longer logged in on
 * stops getting their notifications (pings, payment checks). Logging in again there claims the notifications back.
 */
async function afterEnded(db: Db, userId: string, familyIds: string[]) {
  if (!familyIds.length) return;
  const rows = await db.select({ id: sessions.id, deviceId: sessions.deviceId }).from(sessions).where(inArray(sessions.familyId, familyIds));
  closeStreams(new Set(rows.map((r) => r.id)));
  const devices = [...new Set(rows.map((r) => r.deviceId).filter((d): d is string => !!d))];
  if (!devices.length) return;
  const still = await db.selectDistinct({ deviceId: sessions.deviceId }).from(sessions)
    .where(and(eq(sessions.userId, userId), inArray(sessions.deviceId, devices), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())));
  const gone = devices.filter((d) => !still.some((s) => s.deviceId === d));
  if (gone.length) await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), inArray(pushSubscriptions.deviceId, gone)));
}

/** Ends the user's logins after a password change; `keepSid` keeps that session's whole family (the caller's device). */
export async function revokeSessions(db: Db, userId: string, keepSid?: string) {
  const [keep] = keepSid ? await db.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.id, keepSid)) : [];
  const ended = await db.update(sessions).set({ revokedAt: new Date(), revokedReason: "password" })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), keep ? ne(sessions.familyId, keep.familyId) : undefined))
    .returning({ familyId: sessions.familyId });
  await afterEnded(db, userId, [...new Set(ended.map((e) => e.familyId))]);
}

/** preHandler: the server-side permission check (never trust the client). */
export function requirePerm(action: Action) {
  return async (req: FastifyRequest) => {
    if (!can(actorOf(req), action)) throw new AppError(403, "forbidden", deniedMessage(action));
  };
}

/** Any one of these switches opens the route (a screen several switches lead to). */
export function requireAnyPerm(actions: readonly Action[]) {
  return async (req: FastifyRequest) => {
    if (!actions.some((a) => can(actorOf(req), a))) throw new AppError(403, "forbidden", "ليس لديك صلاحية لهذا الإجراء. اطلب من الإدارة تفعيلها.");
  };
}

const Refresh = z.object({ refreshToken: z.string().min(20).max(200) });
const Login = z.object({
  username: z.string().trim().min(1).max(64), password: z.string().min(1).max(256), deviceId: z.string().max(64).optional(), deviceKey: z.string().max(128).optional(),
  // The logins this device is replacing (switch user): ended here when the app could not reach /auth/logout at the time.
  endRefreshTokens: z.array(Refresh.shape.refreshToken).max(5).optional(),
});

/** Logout: ends the whole login (family) the refresh token belongs to; an unknown or ended token does nothing. */
async function endLogin(db: Db, refreshToken: string) {
  const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, sha256(refreshToken)));
  if (!s) return;
  await db.update(sessions).set({ revokedAt: new Date(), revokedReason: "logout" }).where(and(eq(sessions.familyId, s.familyId), isNull(sessions.revokedAt)));
  await afterEnded(db, s.userId, [s.familyId]);
}

export function authRoutes(app: FastifyInstance, db: Db, cfg: Config) {
  const auth = authenticate(db, cfg);

  // Wrong-password limits: see login-limit.ts (per account + address, per address, per account unless a known device).
  const limits = loginLimiter(cfg.loginPerMin);
  const keys = deviceKeys(cfg);
  void noUserHash(); // ready before the first login, so that one is not slower either
  const TOO_MANY = () => new AppError(429, "too_many_attempts", "محاولات كثيرة. انتظر دقيقة ثم حاول مرة أخرى.");

  app.post("/auth/login", async (req) => {
    const body = Login.parse(req.body);
    const username = body.username.toLowerCase();
    if (!limits.tryFrom(username, req.ip)) throw TOO_MANY();
    const [u] = await db.select().from(users).where(and(eq(users.username, username), isNull(users.archivedAt)));
    // Does this device hold the key this account gave it at an earlier login, and was that login not ended against it
    // (logins screen, stolen token, password change)?
    const knownDevice = !!u && !!body.deviceId && !!body.deviceKey && keys.ok(u.id, body.deviceId, body.deviceKey)
      && await deviceTrusted(db, u.id, body.deviceId);
    if (!knownDevice && !limits.tryAccount(username)) { limits.refund(username, req.ip); throw TOO_MANY(); }
    // Always one argon2 check, whether or not the user exists or is active.
    const passwordOk = await verifyPassword(u?.passwordHash ?? (await noUserHash()), body.password);
    const ok = !!u && u.active && passwordOk;
    if (!ok) {
      await audit(db, { id: u?.id, ip: req.ip, deviceId: body.deviceId }, "auth.login_failed", "user", username, null, (({ userAgent, client }) => ({ userAgent, client }))(originOf(req)));
      throw new AppError(401, "bad_credentials", "اسم المستخدم أو كلمة المرور غير صحيحة.");
    }
    limits.succeeded(username, req.ip, !knownDevice);
    for (const token of body.endRefreshTokens ?? []) await endLogin(db, token);
    const origin = originOf(req);
    const tokens = await issueTokens(db, cfg, u, body.deviceId ?? null, origin);
    await audit(db, { id: u.id, ip: req.ip, deviceId: body.deviceId }, "auth.login", "user", u.id, null, { userAgent: origin.userAgent, client: origin.client });
    return { ...tokens, ...(body.deviceId ? { deviceKey: keys.make(u.id, body.deviceId) } : {}), user: { id: u.id, name: u.displayName, username: u.username, role: u.role, permissions: u.permissions, owner: u.isOwner, mustChangePassword: u.mustChangePassword, priceHistoryLimit: u.priceHistoryLimit, title: u.title } };
  });

  app.post("/auth/refresh", async (req) => {
    const { refreshToken } = Refresh.parse(req.body);
    const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, sha256(refreshToken)));
    if (!s) throw SESSION_ENDED();
    // Ended on purpose (logout, the logins screen, a password change): just ask for a new login, it is not a theft.
    if (s.revokedAt && s.revokedReason && s.revokedReason !== "rotated") throw SESSION_ENDED();
    if (s.revokedAt) {
      // A lost refresh reply or a second tab re-sends the token it just rotated: allow it for 30 s while its family is still live.
      const [live] = Date.now() - s.revokedAt.getTime() < 30_000
        ? await db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.familyId, s.familyId), isNull(sessions.revokedAt))).limit(1) : [];
      if (!live) {
        // A rotated token was used again: treat as stolen and end the whole login family.
        await db.update(sessions).set({ revokedAt: new Date(), revokedReason: "reuse" }).where(and(eq(sessions.familyId, s.familyId), isNull(sessions.revokedAt)));
        await audit(db, { id: s.userId, ip: req.ip }, "auth.refresh_reuse", "session", s.familyId);
        throw SESSION_ENDED();
      }
    }
    if (s.expiresAt.getTime() < Date.now()) throw SESSION_ENDED();
    const [u] = await db.select().from(users).where(eq(users.id, s.userId));
    if (!u || !u.active) throw SESSION_ENDED();
    // New row first, then retire the old one: the login always has a live row, so its requests in flight keep working.
    const tokens = await issueTokens(db, cfg, u, s.deviceId, originOf(req), s.familyId);
    if (!s.revokedAt) await db.update(sessions).set({ revokedAt: new Date(), revokedReason: "rotated" }).where(eq(sessions.id, s.id));
    return tokens;
  });

  app.post("/auth/logout", async (req) => {
    const { refreshToken } = Refresh.parse(req.body);
    await endLogin(db, refreshToken);
    return { ok: true };
  });

  /*
   * Logins screen: where an account is logged in, its recent login attempts, and ending a login on another device.
   * Anyone sees and ends their own. settings.manage sees and ends other people's, under the users screen's rules:
   * an owner's logins only by that owner, an admin's only by an owner.
   */
  const target = async (req: FastifyRequest, userId?: string) => {
    const me = actorOf(req);
    const id = userId ?? me.id;
    if (id === me.id) return id;
    if (!can(me, "settings.manage")) throw new AppError(403, "forbidden", deniedMessage("settings.manage"));
    const [u] = await db.select({ owner: users.isOwner, role: users.role }).from(users).where(eq(users.id, id));
    if (!u) throw new AppError(404, "not_found", "المستخدم غير موجود.");
    if (u.owner) throw new AppError(403, "owner_locked", "حساب المالك مقفول: محدش يقدر يغيّره غير صاحبه.");
    if (u.role === "admin" && !me.owner) throw new AppError(403, "owners_only", "حسابات الإدارة يضيفها ويعدّلها المالك بس.");
    return id;
  };
  const Who = z.object({ userId: z.uuid().optional() });

  app.get("/auth/sessions", { preHandler: auth }, async (req) => {
    const userId = await target(req, Who.parse(req.query).userId);
    const me = actorOf(req);
    const [mine] = me.sid ? await db.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.id, me.sid)) : [];
    // One login = one family of rows (each refresh adds one): first row = when it logged in, last row = last seen.
    const r = (await db.execute(sql`select family_id, device_id, min(created_at) as signed_in_at, max(created_at) as last_seen_at,
        (array_agg(ip order by created_at desc) filter (where ip is not null))[1] as ip,
        (array_agg(user_agent order by created_at desc) filter (where user_agent is not null))[1] as user_agent,
        (array_agg(client order by created_at desc) filter (where client is not null))[1] as client
      from sessions where user_id = ${userId} group by family_id, device_id
      having bool_or(revoked_at is null and expires_at > now()) order by max(created_at) desc`)) as unknown as {
      rows: { family_id: string; device_id: string | null; signed_in_at: Date | string; last_seen_at: Date | string; ip: string | null; user_agent: string | null; client: string | null }[];
    };
    const iso = (d: Date | string) => new Date(d).toISOString();
    return r.rows.map((x) => ({
      id: x.family_id, deviceId: x.device_id, signedInAt: iso(x.signed_in_at), lastSeenAt: iso(x.last_seen_at),
      ip: x.ip, userAgent: x.user_agent, client: x.client, current: x.family_id === mine?.familyId,
    }));
  });

  /** Recent login attempts (good and failed), and logins ended from the logins screen. */
  app.get("/auth/logins", { preHandler: auth }, async (req) => {
    const userId = await target(req, Who.parse(req.query).userId);
    const rows = await db.select({ at: auditLog.at, action: auditLog.action, ip: auditLog.ip, deviceId: auditLog.deviceId, after: auditLog.after, by: users.displayName })
      .from(auditLog).leftJoin(users, eq(users.id, auditLog.userId))
      .where(or(
        and(eq(auditLog.userId, userId), inArray(auditLog.action, ["auth.login", "auth.login_failed", "auth.refresh_reuse", "auth.password_change"])),
        and(eq(auditLog.action, "auth.session_end"), eq(auditLog.entityId, userId)),
      )).orderBy(desc(auditLog.at)).limit(100);
    return rows.map((r) => {
      const a = (r.after ?? {}) as { userAgent?: string | null; client?: string | null; deviceId?: string | null };
      return { at: r.at, action: r.action, ip: r.ip, deviceId: r.action === "auth.session_end" ? a.deviceId ?? null : r.deviceId, userAgent: a.userAgent ?? null, client: a.client ?? null, by: r.action === "auth.session_end" ? r.by : null };
    });
  });

  /** End one login on whatever device it is on: the device goes back to the login page on its next request. */
  app.post("/auth/sessions/:id/end", { preHandler: auth }, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const [s] = await db.select({ userId: sessions.userId, deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.familyId, id)).limit(1);
    if (!s) throw new AppError(404, "not_found", "تسجيل الدخول ده مش موجود.");
    await target(req, s.userId);
    const ended = await db.update(sessions).set({ revokedAt: new Date(), revokedReason: "remote" })
      .where(and(eq(sessions.familyId, id), isNull(sessions.revokedAt))).returning({ id: sessions.id });
    if (ended.length) await audit(db, actorOf(req), "auth.session_end", "user", s.userId, null, { familyId: id, deviceId: s.deviceId });
    await afterEnded(db, s.userId, [id]);
    return { ok: true };
  });

  /** End every login of the account except the one asking (or, for someone else's account, all of them). */
  app.post("/auth/sessions/end-others", { preHandler: auth }, async (req) => {
    const userId = await target(req, Who.parse(req.body ?? {}).userId);
    const me = actorOf(req);
    const [keep] = userId === me.id && me.sid ? await db.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.id, me.sid)) : [];
    const ended = await db.update(sessions).set({ revokedAt: new Date(), revokedReason: "remote" })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()), keep ? ne(sessions.familyId, keep.familyId) : undefined))
      .returning({ familyId: sessions.familyId, deviceId: sessions.deviceId });
    const families = [...new Map(ended.map((e) => [e.familyId, e.deviceId])).entries()];
    for (const [familyId, deviceId] of families) await audit(db, me, "auth.session_end", "user", userId, null, { familyId, deviceId });
    await afterEnded(db, userId, families.map(([f]) => f));
    return { ended: families.length };
  });

  app.get("/auth/me", { preHandler: auth }, async (req) => {
    const a = actorOf(req);
    const [u] = await db.select({ id: users.id, name: users.displayName, username: users.username, role: users.role, permissions: users.permissions, owner: users.isOwner, mustChangePassword: users.mustChangePassword, priceHistoryLimit: users.priceHistoryLimit, title: users.title }).from(users).where(eq(users.id, a.id));
    return u;
  });

  /** Every user changes their own password here (forced after an admin typed it, or by choice). */
  app.post("/auth/change-password", {
    preHandler: auth,
    // Per user (runs after auth): colleagues behind one shop address do not share it, and a new address does not reset it.
    config: { rateLimit: { max: cfg.loginPerMin, timeWindow: "1 minute", hook: "preHandler", keyGenerator: (req: FastifyRequest) => `u:${req.actor?.id ?? req.ip}` } },
  }, async (req) => {
    const a = actorOf(req);
    const p = z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(8, "كلمة المرور الجديدة 8 حروف على الأقل.").max(128) }).parse(req.body);
    const [u] = await db.select().from(users).where(eq(users.id, a.id));
    if (!u || !(await verifyPassword(u.passwordHash, p.currentPassword))) {
      await audit(db, a, "auth.password_change_failed", "user", a.id);
      throw new AppError(422, "bad_password", "كلمة المرور الحالية مش صح.");
    }
    if (p.newPassword === p.currentPassword) throw new AppError(422, "same_password", "اختار كلمة مرور جديدة غير القديمة.");
    await db.update(users).set({ passwordHash: await hashPassword(p.newPassword), mustChangePassword: false, updatedAt: new Date() }).where(eq(users.id, a.id));
    await revokeSessions(db, a.id, a.sid);
    await audit(db, a, "auth.password_change", "user", a.id);
    return { ok: true };
  });
}
