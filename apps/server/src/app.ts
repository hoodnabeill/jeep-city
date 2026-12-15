import { readFile } from "node:fs/promises";
import { BlockList, isIP } from "node:net";
import { join } from "node:path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { sql } from "drizzle-orm";
import { authRoutes } from "./auth/auth";
import type { Config } from "./config";
import type { Db } from "./db/client";
import { AppError, errorHandler } from "./errors";
import { hasNul } from "./http";
import { routes } from "./routes";
import { activityLog } from "./activity";
import { PHONE_KEYS, seesPhones } from "@jc/core";

const PHONES = new Set<string>(PHONE_KEYS);
/** Every customer phone field in an answer becomes null (lists, jobs, lookup, alerts, reports, the device copy). */
function hidePhones(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(hidePhones);
  if (!x || typeof x !== "object" || x instanceof Date || Buffer.isBuffer(x)) return x;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x)) out[k] = PHONES.has(k) && typeof v === "string" ? null : hidePhones(v);
  return out;
}

// The Windows app (Tauri) and the phone apps (Capacitor) call the server from these origins (D-88).
// Auth is a Bearer token, not a cookie, so no other site can act as a logged-in user.
const APP_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "capacitor://localhost", "https://localhost", "http://localhost"];

// Who may tell us the client's address: only the nginx container in front of the API (Docker network) or this machine.
// The API port is not published, so in the shop only nginx, cloudflared and the backup job can reach it directly.
const PROXIES = new BlockList();
for (const [net, bits] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16]] as const) PROXIES.addSubnet(net, bits, "ipv4");
PROXIES.addAddress("::1", "ipv6");
PROXIES.addSubnet("fc00::", 7, "ipv6");
const localPeer = (addr: string) => {
  const a = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  const v = isIP(a);
  return v !== 0 && PROXIES.check(a, v === 4 ? "ipv4" : "ipv6");
};
/**
 * One hop only: if the request came straight from nginx, the client is the last X-Forwarded-For entry (the one nginx
 * wrote); anything a client put before it is ignored. A client that reaches the API directly is its own address.
 */
export const trustProxy = (addr: string, hop: number) => hop === 0 && localPeer(addr);

export async function buildApp(db: Db, cfg: Config, opts: { logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy, bodyLimit: 2 * 1024 * 1024 });
  await app.register(rateLimit, { global: false });
  // Newer Chromium (Windows WebView2, Android WebView) asks before an app reaches a private address like 192.168.1.24:
  // say yes, so the shop LAN works and the apps need not fall back to the tunnel.
  app.addHook("onRequest", async (req, reply) => { if (req.headers["access-control-request-private-network"]) reply.header("access-control-allow-private-network", "true"); });
  // @fastify/cors 11 allows only GET/HEAD/POST by default: the apps' PATCH/PUT/DELETE were refused and looked like "no connection".
  await app.register(cors, { origin: APP_ORIGINS, methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"], allowedHeaders: ["authorization", "content-type", "x-device-id", "x-client"], maxAge: 86400 });
  app.setErrorHandler(errorHandler);
  // /sync/push is skipped: it replays each queued write through the app, where this check refuses that one write only.
  app.addHook("preValidation", async (req) => {
    if (req.routeOptions.url === "/sync/push") return;
    if (hasNul(req.body) || hasNul(req.query) || hasNul(req.params)) throw new AppError(422, "bad_text", "في حرف مخفي غير مسموح في الكلام المكتوب. امسح الخانة واكتبها تاني.");
  });
  /** Health check for Docker and the README: database reachable, age of the last good backup. A database that does not
   * answer within 2 s counts as down, so the check says 503 instead of hanging. */
  app.get("/health", async (_req, reply) => {
    let timer: NodeJS.Timeout | undefined;
    const dbOk = await Promise.race([
      db.execute(sql`select 1`).then(() => true, () => false),
      new Promise<false>((ok) => { timer = setTimeout(() => ok(false), 2_000); }),
    ]).finally(() => clearTimeout(timer));
    const last = cfg.backupDir ? await readFile(join(cfg.backupDir, "last-ok"), "utf8").then((s) => s.trim(), () => null) : undefined;
    const backupAgeHours = last ? Math.round((Date.now() - Date.parse(last)) / 36e5) : null;
    if (!dbOk) reply.status(503);
    return { ok: dbOk, db: dbOk, ...(last !== undefined ? { lastBackup: last, backupAgeHours, backupLate: backupAgeHours === null || backupAgeHours > 26 } : {}) };
  });
  // A user without «يشوف أرقام تليفونات العملاء» never receives a customer's number, whatever the route.
  app.addHook("preSerialization", async (req, _reply, payload) => (req.actor && !seesPhones(req.actor) ? hidePhones(payload) : payload));
  authRoutes(app, db, cfg);
  routes(app, db, cfg);
  activityLog(app, db);
  return app;
}
