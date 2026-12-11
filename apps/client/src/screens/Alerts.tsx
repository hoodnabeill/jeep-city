import { useEffect, useRef, useState, type ReactNode } from "react";
import { BellRing, Check, MessageCircle, Plus } from "lucide-react";
import { fillTemplate, firstName, whatsappLink } from "@jc/core";
import { Button, Dialog, Field, Input, Money, Panel, Textarea, useFmt } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { api, type ApiError } from "../data/api";
import { useAction, useApi, useLongStayDays } from "../data/hooks";
import { daysIn, Link, useCan } from "../lib";
import type { WorkOrderRow } from "../data/types";
import { carName, CarPlate, useWaTemplates } from "./common";

export type Reminder = {
  id: string; kind: "service" | "note"; dueDate: string | null; dueKm: number | null; note: string | null; doneAt: string | null; due: boolean;
  vehicleId: string | null; customerId: string | null; customerName: string | null; mobile: string | null; whatsapp: string | null;
  make: string | null; model: string | null; plateType: string | null; plateLetters: string | null; plateDigits: string | null; lastKm: number | null;
};
type AlertFeed = { reminders: Reminder[]; debts: { id: string; name: string; mobile: string | null; balance: number; since: string }[]; debtDays?: number };

/** "يوم 2026/12/01" or "عند 120,000 كم" for the WhatsApp text and the list. */
export function useWhen() {
  const f = useFmt();
  return (r: Pick<Reminder, "dueDate" | "dueKm">) => [r.dueDate && `يوم ${f.date(r.dueDate)}`, r.dueKm && `عند ${f.n(r.dueKm)} كم`].filter(Boolean).join(" أو ");
}

/** One reminder row. Top level, so a refresh of the page does not remount every row. */
function Row({ r, tpl, onDone }: { r: Reminder; tpl?: { text: string }; onDone: (r: Reminder) => void }) {
  const f = useFmt();
  const when = useWhen();
  const car = r.make ? carName({ make: r.make, model: r.model, variant: null }) : "";
  const href = r.kind === "service" && tpl ? whatsappLink(r.whatsapp ?? r.mobile ?? "", fillTemplate(tpl.text, { "الاسم": firstName(r.customerName ?? ""), "السيارة": car || "سيارتك", "الموعد": when(r) })) : null;
  return (
    <tr>
      <td>{r.vehicleId ? <Link to={`/cars/${r.vehicleId}`}><CarPlate v={r} /></Link> : <span className="subtle">مذكرة</span>}</td>
      <td><span className="cell-main">{r.customerName ?? r.note ?? "—"}</span>{r.customerName && r.note && <span className="cell-sub">{r.note}</span>}</td>
      <td>{when(r)}{r.dueKm && r.lastKm != null && <span className="cell-sub">آخر قراءة {f.n(r.lastKm)} كم</span>}</td>
      <td><span className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
        {href && <a className="btn btn--whatsapp btn--sm" href={href} target="_blank" rel="noreferrer"><MessageCircle />واتساب</a>}
        <Button size="sm" icon={<Check />} onClick={() => onDone(r)}>تم</Button>
      </span></td>
    </tr>
  );
}

/** A panel body that waits for its own request: loading and error show PageState, never the empty text. */
function Gate<T>({ q, children }: { q: { data?: T; loading: boolean; error?: ApiError; reload: () => void }; children: (d: T) => ReactNode }) {
  return q.data ? <>{children(q.data)}</> : <div style={{ padding: 16 }}><PageState loading={q.loading} error={q.error} onRetry={q.reload} /></div>;
}

export function Alerts() {
  const f = useFmt();
  const run = useAction();
  const seeDebts = useCan("customer.viewBalance");
  const tpl = useWaTemplates().find((t) => t.id === "reminder");
  const feed = useApi<AlertFeed>("/alerts");
  const open = useApi<Reminder[]>("/reminders?status=open");
  const inShop = useApi<WorkOrderRow[]>("/work-orders?status=in_shop");
  const longDays = useLongStayDays();
  const [newOpen, setNewOpen] = useState(false);
  const [n, setN] = useState({ dueDate: "", note: "" });
  const done = (r: Reminder) => run(() => api(`/reminders/${r.id}`, { method: "PATCH", body: { done: true } }), "تم.");
  const saving = useRef(false); // a second Enter while the first save runs writes nothing
  const dateRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (newOpen) dateRef.current?.focus(); }, [newOpen]); // the dialog is already open here, so the field can take focus

  const table = (rows: Reminder[], empty: string) => (
    <div className="table-wrap"><table className="table table--compact">
      <thead><tr><th>السيارة</th><th>العميل / المذكرة</th><th>الموعد</th><th><span className="sr-only">إجراءات</span></th></tr></thead>
      <tbody>{rows.map((r) => <Row key={r.id} r={r} tpl={tpl} onDone={done} />)}{!rows.length && <tr><td colSpan={4} className="subtle">{empty}</td></tr>}</tbody>
    </table></div>
  );

  return (
    <div className="stack alerts-page">
      <PageHead title="المذكرات والتنبيهات" hint="تذكيرات الصيانة القادمة، المذكرات، والسيارات والمديونيات المتأخرة"
        actions={<Button variant="primary" icon={<Plus />} onClick={() => setNewOpen(true)}>مذكرة جديدة</Button>} />
      <Panel title="تذكيرات حان موعدها" icon={<BellRing />} flush><Gate q={feed}>{(d) => table(d.reminders, "لا توجد تذكيرات مستحقة الآن.")}</Gate></Panel>
      <div className="grid-2">
        <Panel title={`سيارات في الورشة ${f.n(longDays)} أيام أو أكثر`} flush>
          <Gate q={inShop}>{(rows) => {
            const long = rows.filter((w) => daysIn(w.enteredAt) >= longDays);
            return (
              <div className="table-wrap"><table className="table table--compact">
                <thead><tr><th>السيارة</th><th>أمر الشغل</th><th className="num">الأيام</th></tr></thead>
                <tbody>
                  {long.map((w) => <tr key={w.id}><td><CarPlate v={w.vehicle} /></td><td><Link to={`/work-orders/${w.id}`} className="link">{f.s(w.number)}</Link> <span className="cell-sub">{w.customer.name}</span></td><td className="num">{f.n(daysIn(w.enteredAt))}</td></tr>)}
                  {!long.length && <tr><td colSpan={3} className="subtle">لا توجد سيارات متأخرة.</td></tr>}
                </tbody>
              </table></div>
            );
          }}</Gate>
        </Panel>
        {seeDebts && (
          <Panel title={`مديونيات أقدم من ${f.n(feed.data?.debtDays ?? 30)} يومًا`} flush>
            <Gate q={feed}>{(d) => (
              <div className="table-wrap"><table className="table table--compact">
                <thead><tr><th>العميل</th><th>آخر حركة</th><th className="num">المديونية</th></tr></thead>
                <tbody>
                  {d.debts.map((x) => <tr key={x.id}><td><Link to={`/customers/${x.id}`} className="link">{x.name}</Link></td><td className="num">{f.date(x.since)}</td><td className="num"><Money pt={x.balance} cur={false} /></td></tr>)}
                  {!d.debts.length && <tr><td colSpan={3} className="subtle">لا توجد مديونيات متأخرة.</td></tr>}
                </tbody>
              </table></div>
            )}</Gate>
          </Panel>
        )}
      </div>
      <Panel title="تذكيرات ومذكرات قادمة" flush><Gate q={open}>{(rows) => table(rows.filter((r) => !r.due), "لا توجد تذكيرات قادمة. أضف تذكير صيانة من صفحة أمر الشغل.")}</Gate></Panel>

      <Dialog open={newOpen} onClose={() => setNewOpen(false)} title="مذكرة جديدة"
        footer={<><Button onClick={() => setNewOpen(false)}>رجوع</Button><Button type="submit" form="new-note" variant="primary" disabled={!n.dueDate || !n.note.trim()}>حفظ</Button></>}>
        <form id="new-note" onSubmit={async (e) => {
          e.preventDefault();
          if (saving.current || !n.dueDate || !n.note.trim()) return;
          saving.current = true;
          try {
            const r = await run(() => api("/reminders", { method: "POST", body: { kind: "note", dueDate: n.dueDate, note: n.note } }), "تم حفظ المذكرة.");
            if (r) { setNewOpen(false); setN({ dueDate: "", note: "" }); }
          } finally { saving.current = false; }
        }}>
          <div className="form-grid" style={{ ["--cols" as string]: 1 }}>
            <Field label="التاريخ" required><Input ref={dateRef} type="date" value={n.dueDate} onChange={(e) => setN({ ...n, dueDate: e.target.value })} /></Field>
            <Field label="المذكرة" required><Textarea value={n.note} onChange={(e) => setN({ ...n, note: e.target.value })} placeholder="مثال: الاتصال بالمورد بخصوص طلبية الفلاتر"
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} /></Field>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
