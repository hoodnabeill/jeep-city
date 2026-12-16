/**
 * The offline queue's rules shared by the app and the server (S6).
 *  - offlineLabel: which writes a device may keep while offline. The server replays these (and a few more, sync.ts).
 *  - settleQueue:  the outbox after a push answered, worked on the copy saved on disk so every tab shares one outbox.
 *  - undoWrite:    take a refused write back out of the device's copy of the shop data.
 */

const ID = "[0-9a-f-]{36}";
/** Matched against `METHOD path`; the label is what the waiting list and the failures show. */
export const OFFLINE_WRITES: readonly (readonly [RegExp, string])[] = [
  [/^POST \/customers$/, "عميل جديد"],
  [/^POST \/vehicles$/, "سيارة جديدة"],
  [/^POST \/work-orders$/, "فتح أمر شغل"],
  [new RegExp(`^PATCH /work-orders/${ID}$`), "تعديل أمر شغل"],
  [new RegExp(`^POST /work-orders/${ID}/lines$`), "إضافة بند"],
  [new RegExp(`^PATCH /work-orders/${ID}/lines/${ID}$`), "تعديل بند"],
  [new RegExp(`^DELETE /work-orders/${ID}/lines/${ID}$`), "حذف بند"],
  [/^POST \/statements$/, "حفظ بيان"],
  [/^PUT \/attendance$/, "حضور وانصراف"],
  // Phase F: inventory and money writes (each money and stock create carries its form id, so a repeat is applied once).
  [new RegExp(`^PUT /stock-counts/${ID}/lines$`), "إدخال جرد"],
  [new RegExp(`^POST /stock-counts/${ID}/scan$`), "إدخال جرد"],
  [/^POST \/purchases$/, "فاتورة مشتريات"],
  [/^POST \/purchase-returns$/, "مرتجع مشتريات"],
  [/^POST \/stock\/adjust$/, "تسوية رصيد"],
  [/^POST \/items$/, "صنف جديد"],
  [new RegExp(`^PATCH /items/${ID}$`), "تعديل صنف"],
  [new RegExp(`^POST /customers/${ID}/payments$`), "دفعة عميل"],
  [new RegExp(`^POST /suppliers/${ID}/payments$`), "دفعة مورد"],
  [new RegExp(`^POST /suppliers/${ID}/old-invoices$`), "فاتورة مورد قديمة"],
  [/^POST \/cash\/movements$/, "حركة خزنة"],
  [/^POST \/expenses$/, "مصروف"],
  [/^POST \/staff\/entries$/, "حركة موظف"],
  [/^POST \/staff\/salaries$/, "قبض مرتب"],
  [new RegExp(`^PATCH /users/${ID}$`), "تغيير اسم مستخدم"],
];

/** The queue label, or undefined for a write that needs the server. A user change queues only as a rename (role, permissions, password and active need the server). */
export function offlineLabel(method: string, path: string, body?: unknown): string | undefined {
  if (method === "PATCH" && path.startsWith("/users/") && Object.keys(body && typeof body === "object" ? body : {}).join() !== "displayName") return undefined;
  return OFFLINE_WRITES.find(([r]) => r.test(`${method} ${path}`))?.[1];
}

/** A catalog line's category, the same on the server and on an offline device (H21): a labor item flagged «خدمة» (washing) bills as a service, anything else as its type. */
export const lineCategory = <T extends string>(it: { type: T; isService?: boolean | null }): T | "service" => (it.isService ? "service" : it.type);

type Queued = { id: string; tries?: number };
export const SERVER_FAILED_MESSAGE = "الخادم مقدرش يحفظ التغيير ده.";

/**
 * The outbox and failures after a push: saved writes leave, refused ones move to the failures with the server's message,
 * a server error counts a try and after `maxTries` becomes a failure too (so the ones behind it can go on).
 * `outbox` and `failed` are the lists as saved on disk now (another tab may have changed them): an id no longer waiting is
 * skipped. `rejected` lists the writes that left as failures, for undoWrite.
 */
export function settleQueue<M extends Queued>(
  outbox: M[], failed: (M & { message: string })[], done: string[], refused: { id: string; message: string }[], serverFailed: string[], maxTries: number,
): { outbox: M[]; failed: (M & { message: string })[]; rejected: M[] } {
  const msg = new Map(refused.map((r) => [r.id, r.message]));
  const box = outbox.map((m) => {
    if (!serverFailed.includes(m.id)) return m;
    const tries = (m.tries ?? 0) + 1;
    if (tries >= maxTries && !msg.has(m.id)) msg.set(m.id, SERVER_FAILED_MESSAGE);
    return { ...m, tries };
  });
  const rejected = box.filter((m) => msg.has(m.id));
  const gone = new Set([...done, ...msg.keys()]);
  return { outbox: box.filter((m) => !gone.has(m.id)), failed: [...failed, ...rejected.map((m) => ({ ...m, message: msg.get(m.id)! }))], rejected };
}

type Row = Record<string, unknown>;
/**
 * What an offline write did to the device copy, kept with it in the outbox so a refusal can take it back (C4).
 *  created: rows it added ([table, id], settings by key). changed: fields as they were before (undefined = the field was
 *  not there), with the row's server_seq then. stock: what it added to a level ([variantId, qtyMilli, server_seq then]).
 */
export type Undo = {
  created?: [table: string, key: string][];
  changed?: { table: string; key: string; seq?: number; before: Row }[];
  stock?: [variantId: string, qtyMilli: number, seq?: number][];
};

const keyOf = (table: string, r: Row) => (table === "settings" ? r.key : r.id);

/**
 * Take a refused write back out of the copy. Rows the server has sent since (they carry a newer server_seq) are the
 * server's truth and stay as they are; a field a later waiting write changed too is left for that write.
 */
export function undoWrite(copy: Record<string, Row[]>, undo: Undo, waiting: (Undo | undefined)[]) {
  for (const [table, key] of undo.created ?? []) {
    // A row the server has (it came down with a server_seq) is not this device's ghost.
    if (copy[table]) copy[table] = copy[table].filter((r) => keyOf(table, r) !== key || r.serverSeq != null);
  }
  for (const c of undo.changed ?? []) {
    const row = copy[c.table]?.find((r) => keyOf(c.table, r) === c.key);
    if (!row || row.serverSeq !== c.seq) continue;
    const later = new Set(waiting.flatMap((u) => (u?.changed ?? []).filter((x) => x.table === c.table && x.key === c.key).flatMap((x) => Object.keys(x.before))));
    for (const [k, v] of Object.entries(c.before)) {
      if (later.has(k)) continue;
      if (v === undefined) delete row[k]; else row[k] = v;
    }
  }
  for (const [variantId, qtyMilli, seq] of undo.stock ?? []) {
    const lvl = copy.stockLevels?.find((s) => s.variantId === variantId);
    if (lvl && lvl.serverSeq === seq) lvl.qtyMilli = Number(lvl.qtyMilli) - qtyMilli;
  }
}
