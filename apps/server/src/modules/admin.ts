/** Settings, payment methods, numbering starts, users, technicians, audit log (Admin). */
import { and, desc, eq, gte, isNull, lt, lte, max, sql } from "drizzle-orm";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { ACTIONS, can, CATEGORIES, uuidv7, type Action } from "@jc/core";
import { audit } from "../audit";
import { actorOf, hashPassword, requirePerm, revokeSessions } from "../auth/auth";
import type { Db } from "../db/client";
import { auditLog, employees, numberSeries, paymentMethods, plateTypes, purchases, settings, statements, technicians, users, workOrders } from "../db/schema";
import { AppError, notFound } from "../errors";
import { bpIn, Id } from "../http";


/** An audit row's before/after without cost fields; `money`: without any amount either (a purchase row). */
function withoutCost(v: unknown, money: boolean): unknown {
  if (Array.isArray(v)) return v.map((x) => withoutCost(x, money));
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !/cost/i.test(k) && !(money && /(Pt|price)$/i.test(k))).map(([k, x]) => [k, withoutCost(x, money)]));
}

export function adminRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  const admin = [auth, requirePerm("settings.manage")];

  /* Settings: everyone reads (shop name, texts, digits); only Admin writes. */
  app.get("/settings", { preHandler: auth }, async () => {
    const rows = await db.select({ key: settings.key, value: settings.value }).from(settings);
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  });
  app.put("/settings/:key", { preHandler: admin }, async (req) => {
    const { key } = z.object({ key: z.string().regex(/^[a-z][a-zA-Z0-9.]{1,63}$/) }).parse(req.params);
    // system.* belongs to the server: system.dbId tells every device which database it syncs with (D-79), and a new
    // value would send every device's unsent work to «failed».
    if (key.startsWith("system.")) throw new AppError(403, "setting_reserved", "الإعداد ده بيحدده السيستم ومينفعش يتعدل.");
    const { value } = z.object({ value: z.unknown() }).parse(req.body);
    // VAT rates feed every statement's totals: a rate that is not 0–100% would break them.
    if (key === "vat") z.looseObject({ enabled: z.boolean(), rateBp: z.partialRecord(z.enum(CATEGORIES), bpIn) }).parse(value);
    const [old] = await db.select().from(settings).where(eq(settings.key, key));
    await db.insert(settings).values({ key, value: value ?? null, updatedBy: actorOf(req).id })
      .onConflictDoUpdate({ target: settings.key, set: { value: value ?? null, updatedAt: new Date(), updatedBy: actorOf(req).id } });
    await audit(db, actorOf(req), "settings.update", "setting", key, old?.value ?? null, value);
    return { key, value };
  });

  app.get("/payment-methods", { preHandler: auth }, async () => db.select().from(paymentMethods).orderBy(paymentMethods.sort));
  app.put("/payment-methods", { preHandler: admin }, async (req) => {
    const list = z.array(z.object({ id: z.string().regex(/^[a-z_]{2,32}$/), label: z.string().trim().min(1).max(40), needsReference: z.boolean(), isCredit: z.boolean(), isCash: z.boolean(), active: z.boolean() })).min(1).parse(req.body);
    await db.transaction(async (tx) => {
      for (const [i, m] of list.entries()) await tx.insert(paymentMethods).values({ ...m, sort: i + 1 }).onConflictDoUpdate({ target: paymentMethods.id, set: { ...m, sort: i + 1 } });
      await audit(tx, actorOf(req), "settings.payment_methods", "payment_methods", undefined, null, list);
    });
    return db.select().from(paymentMethods).orderBy(paymentMethods.sort);
  });

  const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
  app.get("/plate-types", { preHandler: auth }, async () => db.select().from(plateTypes).orderBy(plateTypes.sort));
  app.put("/plate-types", { preHandler: admin }, async (req) => {
    const list = z.array(z.object({
      id: z.string().regex(/^[a-z_]{2,32}$/), label: z.string().trim().min(1).max(40), barColor: color.nullable(), textColor: color,
      digitsOnly: z.boolean(), small: z.boolean(), toConfirm: z.boolean(), active: z.boolean(),
    })).min(1).parse(req.body);
    await db.transaction(async (tx) => {
      for (const [i, t] of list.entries()) await tx.insert(plateTypes).values({ ...t, sort: i + 1 }).onConflictDoUpdate({ target: plateTypes.id, set: { ...t, sort: i + 1 } });
      await audit(tx, actorOf(req), "settings.plate_types", "plate_types", undefined, null, list);
    });
    return db.select().from(plateTypes).orderBy(plateTypes.sort);
  });

  /* Numbering starts: the next number can only move past every number already used. */
  app.get("/numbers", { preHandler: admin }, async () => db.select().from(numberSeries));
  app.put("/numbers/:series", { preHandler: admin }, async (req) => {
    const { series } = z.object({ series: z.enum(["work_order", "statement", "direct_sale", "purchase"]) }).parse(req.params);
    const { next } = z.object({ next: z.number().int().positive().max(1e12) }).parse(req.body);
    const used = series === "work_order" ? await db.select({ m: max(workOrders.number) }).from(workOrders)
      : series === "purchase" ? await db.select({ m: max(purchases.number) }).from(purchases)
      : await db.select({ m: max(statements.number) }).from(statements).where(eq(statements.kind, series === "statement" ? "statement" : "direct_sale"));
    const maxUsed = Number(used[0]?.m ?? 0);
    if (next <= maxUsed) throw new AppError(422, "number_used", `الرقم ${next} مستخدم من قبل. أكبر رقم مستخدم ${maxUsed}.`);
    const [old] = await db.select().from(numberSeries).where(eq(numberSeries.series, series));
    await db.update(numberSeries).set({ nextValue: next }).where(eq(numberSeries.series, series));
    await audit(db, actorOf(req), "settings.numbering", "number_series", series, old ?? null, { next });
    return { series, next };
  });

  const UserIn = z.object({
    username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/, "اسم الدخول: حروف إنجليزية وأرقام فقط (3 إلى 32)."),
    displayName: z.string().trim().min(2).max(60),
    role: z.enum(["admin", "engineer"]),
    password: z.string().min(8, "كلمة المرور 8 حروف على الأقل.").max(128),
    /** null = the role's defaults. */
    permissions: z.array(z.enum(ACTIONS as [Action, ...Action[]])).max(ACTIONS.length).nullable().optional(),
    /** Old prices (phase L): how many of a car's last statements show prices; null = all. */
    priceHistoryLimit: z.number().int().min(0).max(1000).nullable().optional(),
    /** The words under the name; empty = the role's word. */
    title: z.string().trim().max(40).nullable().optional(),
    /** Their InstaPay number; set = they receive InstaPay for the shop. Empty = not a receiver. */
    instapayNumber: z.string().trim().max(40).nullable().optional(),
  });
  // Owners (set only on the server, src/tools/set-owners.ts): nobody else can change an owner's account, and once owners
  // exist only an owner can create or change an admin account. Before any owner is set, admins manage admins as before.
  const ownersExist = async () => (await db.select({ id: users.id }).from(users).where(eq(users.isOwner, true)).limit(1)).length > 0;
  const OWNER_LOCKED = () => new AppError(403, "owner_locked", "حساب المالك مقفول: محدش يقدر يغيّره غير صاحبه.");
  const ADMIN_OWNERS_ONLY = () => new AppError(403, "owners_only", "حسابات الإدارة يضيفها ويعدّلها المالك بس.");

  app.get("/users", { preHandler: auth }, async (req) => {
    const all = await db.select({ id: users.id, username: users.username, displayName: users.displayName, role: users.role, permissions: users.permissions, active: users.active, owner: users.isOwner, priceHistoryLimit: users.priceHistoryLimit, title: users.title, instapayNumber: users.instapayNumber }).from(users).where(isNull(users.archivedAt)).orderBy(users.displayName);
    // Everyone else needs the list to pick a reception engineer, nothing more.
    return can(actorOf(req), "settings.manage") ? all : all.filter((u) => u.active).map(({ id, displayName, role }) => ({ id, displayName, role }));
  });
  app.post("/users", { preHandler: admin }, async (req, reply) => {
    const u = UserIn.parse(req.body);
    if (u.role === "admin" && !actorOf(req).owner && (await ownersExist())) throw ADMIN_OWNERS_ONLY();
    const [exists] = await db.select({ id: users.id }).from(users).where(eq(users.username, u.username));
    if (exists) throw new AppError(409, "username_taken", "اسم الدخول مستخدم من قبل.");
    const id = uuidv7();
    // New engineers see no old prices unless set; admins see all.
    const priceHistoryLimit = u.priceHistoryLimit !== undefined ? u.priceHistoryLimit : u.role === "engineer" ? 0 : null;
    // The admin typed this password, so the new user replaces it at the first login.
    await db.insert(users).values({ id, username: u.username, displayName: u.displayName, role: u.role, permissions: u.permissions ?? null, priceHistoryLimit, title: u.title || null, instapayNumber: u.instapayNumber || null, passwordHash: await hashPassword(u.password), mustChangePassword: true, createdBy: actorOf(req).id });
    await audit(db, actorOf(req), "user.create", "user", id, null, { username: u.username, role: u.role, permissions: u.permissions ?? null, priceHistoryLimit });
    reply.status(201);
    return { id };
  });
  app.patch("/users/:id", { preHandler: admin }, async (req) => {
    const { id } = Id.parse(req.params);
    const p = UserIn.omit({ username: true }).partial().extend({ active: z.boolean().optional() }).parse(req.body);
    const [u] = await db.select().from(users).where(eq(users.id, id));
    if (!u) throw notFound("المستخدم");
    const me = actorOf(req);
    // Another owner may fix an owner's name, title and InstaPay number (helping a partner); the rest stays theirs alone.
    const profileOnly = Object.entries(p).every(([k, v]) => v === undefined || ["displayName", "title", "instapayNumber"].includes(k));
    if (u.isOwner && u.id !== me.id && !(me.owner && profileOnly)) throw OWNER_LOCKED();
    // An owner keeps every permission: on their own account only the name and password change.
    if (u.isOwner && (p.role !== undefined || p.permissions !== undefined || p.active !== undefined || p.priceHistoryLimit !== undefined)) throw new AppError(422, "owner_fixed", "صلاحيات المالك ثابتة ومش بتتغير.");
    if ((u.role === "admin" || p.role === "admin") && !u.isOwner && !me.owner && (await ownersExist())) throw ADMIN_OWNERS_ONLY();
    const next = { role: p.role ?? u.role, permissions: p.permissions === undefined ? u.permissions : p.permissions, active: p.active ?? u.active, priceHistoryLimit: p.priceHistoryLimit === undefined ? u.priceHistoryLimit : p.priceHistoryLimit };
    // Only a user manager can get here, so refusing to lock yourself out keeps at least one manager forever.
    if (id === actorOf(req).id && !(next.active && can(next, "settings.manage"))) throw new AppError(422, "self_lockout", "لا يمكنك إيقاف حسابك أو سحب صلاحية إدارة المستخدمين من نفسك.");
    const passwordHash = p.password ? await hashPassword(p.password) : u.passwordHash;
    // One transaction: a rename is replayed from the offline queue (phase F), so a 5xx must mean nothing was saved.
    await db.transaction(async (tx) => {
      await tx.update(users).set({
        displayName: p.displayName ?? u.displayName, role: next.role, permissions: next.permissions, active: next.active, priceHistoryLimit: next.priceHistoryLimit,
        title: p.title === undefined ? u.title : p.title || null,
        instapayNumber: p.instapayNumber === undefined ? u.instapayNumber : p.instapayNumber || null,
        passwordHash, updatedAt: new Date(),
        // A password typed by someone else is temporary; your own is not.
        mustChangePassword: p.password ? id !== me.id : u.mustChangePassword,
      }).where(eq(users.id, id));
      // The user's file follows its on/off switch, like a technician's (GET /staff and the salary sheet read the file).
      // A new password ends that user's logins; on your own account your device stays logged in.
      if (p.password) await revokeSessions(tx, id, id === me.id ? me.sid : undefined);
      if (p.active !== undefined) await tx.update(employees).set({ active: p.active, updatedAt: new Date() }).where(eq(employees.userId, id));
      await audit(tx, actorOf(req), "user.update", "user", id, { displayName: u.displayName, role: u.role, permissions: u.permissions, active: u.active, priceHistoryLimit: u.priceHistoryLimit }, { ...p, password: p.password ? "(changed)" : undefined });
    });
    return { id };
  });

  const TechIn = z.object({ name: z.string().trim().min(2).max(60), phone: z.string().trim().max(30).optional(), active: z.boolean().optional() });
  app.get("/technicians", { preHandler: auth }, async () => db.select().from(technicians).where(isNull(technicians.archivedAt)).orderBy(technicians.name));
  const staff = [auth, requirePerm("staff.manage")];
  app.post("/technicians", { preHandler: staff }, async (req, reply) => {
    const t = TechIn.parse(req.body);
    const id = uuidv7();
    await db.insert(technicians).values({ id, name: t.name, phone: t.phone ?? null, createdBy: actorOf(req).id });
    reply.status(201);
    return { id };
  });
  app.patch("/technicians/:id", { preHandler: staff }, async (req) => {
    const { id } = Id.parse(req.params);
    const t = TechIn.partial().parse(req.body);
    await db.update(technicians).set({ ...t, updatedAt: new Date() }).where(eq(technicians.id, id));
    // The technician's file follows its on/off switch (and PATCH /employees sets it back the other way).
    if (t.active !== undefined) await db.update(employees).set({ active: t.active, updatedAt: new Date() }).where(eq(employees.technicianId, id));
    return { id };
  });

  app.get("/audit", { preHandler: [auth, requirePerm("audit.view")] }, async (req) => {
    const q = z.object({
      entity: z.string().optional(), entityId: z.string().optional(), from: z.iso.date().optional(), to: z.iso.date().optional(),
      userId: z.uuid().optional(), kind: z.enum(["change", "view", "search", "login"]).optional(), before: z.iso.datetime().optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }).parse(req.query);
    const kind = { view: eq(auditLog.action, "view"), search: eq(auditLog.action, "search"), login: sql`${auditLog.action} like 'auth.%'`,
      change: sql`${auditLog.action} not in ('view', 'search') and ${auditLog.action} not like 'auth.%'` };
    const where = and(
      q.entity ? eq(auditLog.entity, q.entity) : undefined, q.entityId ? eq(auditLog.entityId, q.entityId) : undefined,
      q.from ? gte(auditLog.at, new Date(`${q.from}T00:00:00+02:00`)) : undefined, q.to ? lte(auditLog.at, new Date(`${q.to}T23:59:59.999+02:00`)) : undefined,
      q.userId ? eq(auditLog.userId, q.userId) : undefined, q.kind ? kind[q.kind] : undefined, q.before ? lt(auditLog.at, new Date(q.before)) : undefined,
    );
    const rows = await db.select({ id: auditLog.id, at: auditLog.at, action: auditLog.action, entity: auditLog.entity, entityId: auditLog.entityId, before: auditLog.before, after: auditLog.after, user: users.displayName })
      .from(auditLog).leftJoin(users, eq(users.id, auditLog.userId)).where(where).orderBy(desc(auditLog.at)).limit(q.limit);
    if (can(actorOf(req), "cost.view")) return rows;
    // Without «يشوف سعر التكلفة والربح» the rows stay but the cost in them goes: every cost field (an item's opening cost),
    // and every amount on a purchase row (a purchase's total is what the parts cost).
    return rows.map((r) => {
      const purchase = r.entity === "purchase" || /purchase/i.test(r.action);
      return { ...r, before: withoutCost(r.before, purchase), after: withoutCost(r.after, purchase) };
    });
  });

  app.get("/server-time", { preHandler: auth }, async () => ({ now: new Date().toISOString(), seq: Number((await db.execute(sql`select last_value from change_seq`) as unknown as { rows: { last_value: string }[] }).rows[0].last_value) }));
}
