import type { CSSProperties, ReactNode } from "react";
import { GRADE_LABEL, Money, useFmt } from "@jc/ui";
import { useApi, useLongStayDays } from "../data/hooks";
import { daysIn, Link, useCan } from "../lib";
import type { WorkOrderRow } from "../data/types";
import { StatusBadge } from "./common";

export type Reminder = {
  id: string; kind: "service" | "note"; dueDate: string | null; dueKm: number | null; note: string | null; doneAt: string | null; due: boolean;
  vehicleId: string | null; customerId: string | null; customerName: string | null; mobile: string | null; whatsapp: string | null;
  make: string | null; model: string | null; plateType: string | null; plateLetters: string | null; plateDigits: string | null; lastKm: number | null;
};
/** GET /alerts: reminders that are due, and debts older than Settings' days (empty without customer.viewBalance). */
export type AlertFeed = { reminders: Reminder[]; debts: { id: string; name: string; mobile: string | null; balance: number; since: string }[]; debtDays?: number };
/** GET /items/low-stock: one row per variant at or under its minimum. */
export type LowRow = { item: { id: string; nameAr: string; unit: string }; variant: { id: string; grade: keyof typeof GRADE_LABEL | null; qtyMilli: number; minQtyMilli: number } };
export type AlertItem = { key: string; to: string; tag: string; tone: "warn" | "bad"; title: ReactNode; sub: ReactNode };

/**
 * The alerts of the home page, the board, the bell and the alerts page, worked out one way: cars in the shop for Settings'
 * long-stay days or more, stock at or under its minimum (only for item.view, as the server allows), due reminders and late debts.
 * inShop is the caller's own list of cars in the shop; low / feed: false leaves out a request that screen never shows.
 * item.* turns one alert into a row for <AlertList>.
 */
export function useAlerts(inShop: WorkOrderRow[] | undefined, { low = true, feed = true }: { low?: boolean; feed?: boolean } = {}) {
  const f = useFmt();
  const seeStock = useCan("item.view");
  const lowQ = useApi<LowRow[]>(low && seeStock ? "/items/low-stock" : null);
  const feedQ = useApi<AlertFeed>(feed ? "/alerts" : null);
  const longDays = useLongStayDays();
  const item = {
    /** full: the board adds the engineer's notes and the order's state. */
    longStay: (w: WorkOrderRow, full = false): AlertItem => ({
      key: w.id, to: `/work-orders/${w.id}`, tag: "ورشة", tone: "warn",
      title: <><b className="lat">{w.vehicle?.make} {w.vehicle?.model}</b> في الورشة منذ {f.n(daysIn(w.enteredAt))} أيام{full && <>. {w.engineerNotes}</>}</>,
      sub: <>أمر شغل {f.s(w.number)}{full && <> · <StatusBadge status={w.status} /></>}</>,
    }),
    low: ({ item: it, variant: v }: LowRow): AlertItem => ({
      key: v.id, to: `/items/${it.id}`, tag: v.qtyMilli <= 0 ? "نفد" : "مخزون", tone: v.qtyMilli <= 0 ? "bad" : "warn",
      title: <><b>{it.nameAr}</b>{v.grade ? ` · ${GRADE_LABEL[v.grade]}` : ""}</>,
      sub: <>متبقي {f.n(v.qtyMilli / 1000)} {it.unit} · الحد الأدنى {f.n(v.minQtyMilli / 1000)}</>,
    }),
    reminder: (r: Reminder): AlertItem => ({
      key: r.id, to: "/alerts", tag: "تذكير", tone: "warn",
      title: <b>{r.customerName ?? r.note}</b>,
      sub: <>{r.customerName && r.note ? `${r.note} · ` : ""}{r.dueDate ? f.date(r.dueDate) : `${f.n(r.dueKm ?? 0)} كم`}</>,
    }),
    debt: (d: AlertFeed["debts"][number]): AlertItem => ({
      key: d.id, to: `/customers/${d.id}`, tag: "مديونية", tone: "bad",
      title: <b>{d.name}</b>, sub: <><Money pt={d.balance} /> متأخرة</>,
    }),
    /** The board's one row for every customer debt (from /dashboard). */
    debtTotal: (pt: number): AlertItem => ({
      key: "debt-total", to: "/customers?debt=1", tag: "مديونية", tone: "bad",
      title: <><b>مديونيات العملاء</b> <Money pt={pt} /></>, sub: "افتح قائمة العملاء المدينين",
    }),
  };
  return {
    lowQ, feedQ, longDays, item,
    longStay: (inShop ?? []).filter((w) => daysIn(w.enteredAt) >= longDays),
    low: lowQ.data ?? [],
    reminders: feedQ.data?.reminders ?? [],
    debts: feedQ.data?.debts ?? [],
  };
}

/** One list of alert rows (tag, title, detail line), as the board and the bell show them. */
export function AlertList({ items, empty, onPick, style }: { items: AlertItem[]; empty?: ReactNode; onPick?: () => void; style?: CSSProperties }) {
  return (
    <ul className="alerts" style={style}>
      {items.map((a) => (
        <li key={a.key}><Link to={a.to} onClick={onPick}>
          <span className={`alerts__tag ${a.tone}`}>{a.tag}</span>
          <span>{a.title}<br /><span className="muted">{a.sub}</span></span>
        </Link></li>
      ))}
      {!items.length && empty && <li className="hint-line" style={{ padding: "14px 16px" }}>{empty}</li>}
    </ul>
  );
}
