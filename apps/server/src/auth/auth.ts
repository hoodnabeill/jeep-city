import { createHash, randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { can, deniedMessage, uuidv7, type Action, type Role } from "@jc/core";
import { audit, type Actor } from "../audit";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { sessions, users } from "../db/schema";
import { AppError } from "../errors";

/** Only the sync push handler knows this, so only its internal replays can claim to be offline writes. */
export const REPLAY_SECRET = randomBytes(24).toString("hex");

export const hashPassword = (pw: string) => hash(pw); // @node-rs/argon2 defaults to argon2id
export const verifyPassword = (stored: string, pw: string) => verify(stored, pw).catch(() => false);

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

async function issueTokens(db: Db, cfg: Config, user: { id: string; role: Role }, deviceId: string | null, familyId = uuidv7()) {
  const refreshToken = randomBytes(32).toString("base64url");
  const sid = uuidv7();
  await db.insert(sessions).values({
    id: sid, userId: user.id, deviceId, familyId, tokenHash: sha256(refreshToken),
    expiresAt: new Date(Date.now() + cfg.refreshTtlDays * 864e5),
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
    // A password an admin typed (or one from before the owners release) must be replaced before anything else works.
    if (u.mustChangePassword && !PASSWORD_FREE.has(req.routeOptions.url ?? "")) throw new AppError(403, "password_change_required", "غيّر كلمة المرور الأول عشان تكمل.");
    req.actor = { id: u.id, role: u.role ?? role, permissions: u.permissions, owner: u.isOwner, priceHistoryLimit: u.priceHistoryLimit, sid, deviceId: (req.headers["x-device-id"] as string) ?? null, ip: req.ip, offline: req.headers["x-sync-replay"] === REPLAY_SECRET };
  };
}

/** Ends the user's logins after a password change; `keepSid` keeps that session's whole family (the caller's device). */
export async function revokeSessions(db: Db, userId: string, keepSid?: string) {
  const [keep] = keepSid ? await db.select({ familyId: sessions.familyId }).from(sessions).where(eq(sessions.id, keepSid)) : [];
  await db.update(sessions).set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), keep ? ne(sessions.familyId, keep.familyId) : undefined));
}

/** preHandler: the server-side permission check (never trust the client). */
export function requirePerm(action: Action) {
  return async (req: FastifyRequest) => {
    if (!can(actorOf(req), action)) throw new AppError(403, "forbidden", deniedMessage(action));
  };
}

const Login = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(256), deviceId: z.string().max(64).optional() });
const Refresh = z.object({ refreshToken: z.string().min(20).max(200) });

export function authRoutes(app: FastifyInstance, db: Db, cfg: Config) {
  const auth = authenticate(db, cfg);

  app.post("/auth/login", {
    config: {
      rateLimit: {
        // Per username from any IP (X-Forwarded-For is trusted, so an IP key is easy to rotate); preHandler so the body is parsed.
        max: cfg.loginPerMin, timeWindow: "1 minute", hook: "preHandler",
        keyGenerator: (req: FastifyRequest) => String((req.body as { username?: unknown } | undefined)?.username ?? "").trim().toLowerCase(),
      },
    },
  }, async (req) => {
    const body = Login.parse(req.body);
    const username = body.username.toLowerCase();
    const [u] = await db.select().from(users).where(and(eq(users.username, username), isNull(users.archivedAt)));
    const ok = !!u && u.active && (await verifyPassword(u.passwordHash, body.password));
    if (!ok) {
      await audit(db, { id: u?.id, ip: req.ip, deviceId: body.deviceId }, "auth.login_failed", "user", username);
      throw new AppError(401, "bad_credentials", "اسم المستخدم أو كلمة المرور غير صحيحة.");
    }
    const tokens = await issueTokens(db, cfg, u, body.deviceId ?? null);
    await audit(db, { id: u.id, ip: req.ip, deviceId: body.deviceId }, "auth.login", "user", u.id);
    return { ...tokens, user: { id: u.id, name: u.displayName, username: u.username, role: u.role, permissions: u.permissions, owner: u.isOwner, mustChangePassword: u.mustChangePassword, priceHistoryLimit: u.priceHistoryLimit, title: u.title } };
  });

  app.post("/auth/refresh", async (req) => {
    const { refreshToken } = Refresh.parse(req.body);
    const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, sha256(refreshToken)));
    if (!s) throw SESSION_ENDED();
    if (s.revokedAt) {
      // A lost refresh reply or a second tab re-sends the token it just rotated: allow it for 30 s while its family is still live.
      const [live] = Date.now() - s.revokedAt.getTime() < 30_000
        ? await db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.familyId, s.familyId), isNull(sessions.revokedAt))).limit(1) : [];
      if (!live) {
        // A rotated token was used again: treat as stolen and end the whole login family.
        await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.familyId, s.familyId), isNull(sessions.revokedAt)));
        await audit(db, { id: s.userId, ip: req.ip }, "auth.refresh_reuse", "session", s.familyId);
        throw SESSION_ENDED();
      }
    }
    if (s.expiresAt.getTime() < Date.now()) throw SESSION_ENDED();
    const [u] = await db.select().from(users).where(eq(users.id, s.userId));
    if (!u || !u.active) throw SESSION_ENDED();
    if (!s.revokedAt) await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, s.id));
    return issueTokens(db, cfg, u, s.deviceId, s.familyId);
  });

  app.post("/auth/logout", async (req) => {
    const { refreshToken } = Refresh.parse(req.body);
    const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, sha256(refreshToken)));
    if (s) await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.familyId, s.familyId), isNull(sessions.revokedAt)));
    return { ok: true };
  });

  app.get("/auth/me", { preHandler: auth }, async (req) => {
    const a = actorOf(req);
    const [u] = await db.select({ id: users.id, name: users.displayName, username: users.username, role: users.role, permissions: users.permissions, owner: users.isOwner, mustChangePassword: users.mustChangePassword, priceHistoryLimit: users.priceHistoryLimit, title: users.title }).from(users).where(eq(users.id, a.id));
    return u;
  });

  /** Every user changes their own password here (forced after an admin typed it, or by choice). */
  app.post("/auth/change-password", { preHandler: auth, config: { rateLimit: { max: cfg.loginPerMin, timeWindow: "1 minute" } } }, async (req) => {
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
