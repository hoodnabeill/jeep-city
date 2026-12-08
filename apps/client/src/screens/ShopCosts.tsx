/**
 * مصاريف المحل: the shop's running costs (rent, electricity, water, food, drinks and custom categories) by month (phase J).
 * With `outside` it is «مصاريف خارج المحل» (phase K): work done outside (خراطة), Uber, food; optionally on a work order and billed to its customer.
 */
import { useId, useState } from "react";
import { ChevronLeft, ChevronRight, Plus, Receipt } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, Field, IconButton, Input, Money, Panel, Segmented, Select, Switch, useDigits, useFmt } from "@jc/ui";
import { cairoDay, toPt, uuidv7 } from "@jc/core";
import { PageHead, PageState } from "../shell/Shell";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import type { PaymentMethod, WorkOrderRow } from "../data/types";
import { Link } from "../lib";
import { carName } from "./common";
import { NONE, submitWith, useBusy } from "./StaffEntry";

/** The fixed categories (migrations 0016 and 0017) come first, in this order; custom ones follow. */
const FIXED = ["إيجار", "كهربا", "مياه", "أكل", "مشروبات"];
const FIXED_OUTSIDE = ["شغل برا / خراطة", "أوبر ومواصلات", "أكل", "أخرى"];
const NEW = "__new";
type Cat = { id: string; name: string; outside: boolean };
/** One row of GET /expenses. `billedPt`: what it added to the customer's work order (null: not billed, or that line was removed). */
export type CostRow = {
  e: { id: string; amountPt: number; spentAt: string; paidBy: string | null; notes: string | null; fromCash: boolean; supplier: string | null; workOrderId: string | null };
  category: string; outside: boolean; method: string | null; workOrderNumber: number | null; billedPt: number | null;
};
type Form = {
  categoryId: string; newName: string; amount: string; fromCash: "cash" | "outside"; day: string; paidBy: string; notes: string;
  method: string; workOrderId: string; supplier: string; bill: boolean; billPrice: string;
};

const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const shift = (m: string, by: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);
const fixedOf = (outside: boolean) => (outside ? FIXED_OUTSIDE : FIXED);
/** How a cost was paid, in one badge: «كاش · من الخزنة», «فودافون كاش». An old row has no method, only its source. */
export const paidWay = (r: CostRow) => r.e.fromCash ? <Badge>{r.method ? `${r.method} · ` : ""}من الخزنة</Badge> : <Badge tone="outline">{r.method ? `${r.method} · ` : ""}من برا الخزنة</Badge>;

export function ShopCosts({ outside = false }: { outside?: boolean }) {
  const { digits } = useDigits();
  const today = cairoDay(), thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const from = `${month}-01`, to = lastDay(month);
  const [adding, setAdding] = useState(false);
  const label = new Intl.DateTimeFormat(`ar-EG-u-nu-${digits}`, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${from}T00:00:00Z`));

  return (
    <div className="stack bo">
      <PageHead title={outside ? "مصاريف خارج المحل" : "مصاريف المحل"}
        sub={outside ? "شغل برا زي الخراطة، أوبر ومواصلات، أكل. تقدر تربطه بعربية وتحسبه على العميل. كل مصروف بيدخل في ربح شهره." : "الإيجار والكهربا والمياه والأكل والمشروبات وأي بند تاني. كل مصروف بيدخل في ربح شهره."}
        actions={<>
          <div className="row" style={{ gap: 4 }}>
            <IconButton label="الشهر اللي فات" onClick={() => setMonth(shift(month, -1))}><ChevronRight /></IconButton>
            <Input type="month" value={month} max={thisMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="الشهر" style={{ width: 170 }} />
            <IconButton label="الشهر اللي بعده" disabled={month >= thisMonth} onClick={() => setMonth(shift(month, 1))}><ChevronLeft /></IconButton>
          </div>
          <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>إضافة مصروف</Button>
        </>} />

      <MonthView key={month} from={from} to={to} label={label} outside={outside} />
      {adding && <CostDialog outside={outside} onClose={() => setAdding(false)} />}
    </div>
  );
}

/**
 * The add dialog of both screens. Outside costs also take the payment method, the work order, who was paid and the price
 * billed to the customer. `workOrder`: opened from a work order, which is then fixed.
 */
export function CostDialog({ outside, workOrder, onClose }: { outside: boolean; workOrder?: { id: string; number: number }; onClose: () => void }) {
  const run = useAction();
  const f = useFmt();
  const today = cairoDay();
  const catsQ = useApi<Cat[]>("/expense-categories");
  const cats = (catsQ.data ?? []).filter((c) => c.outside === outside);
  const drawer = useApi<{ open: boolean }>("/cash/current");
  const methods = (useApi<PaymentMethod[]>(outside ? "/payment-methods" : null).data ?? []).filter((m) => m.active && !m.isCredit);
  const wos = useApi<WorkOrderRow[]>(outside && !workOrder ? "/work-orders?status=in_shop" : null).data ?? [];
  // `id`: made when the dialog opens and kept until a save succeeds, so an offline retry is saved once (phase F).
  const [id] = useState(uuidv7);
  const [busy, once] = useBusy();
  const formId = useId();
  const [form, setForm] = useState<Form>({ categoryId: "", newName: "", amount: "", fromCash: "cash", day: today, paidBy: "", notes: "", method: "cash", workOrderId: workOrder?.id ?? "", supplier: "", bill: false, billPrice: "" });
  const fixed = fixedOf(outside);
  const sorted = [...cats].sort((a, b) => (fixed.indexOf(a.name) + 1 || 99) - (fixed.indexOf(b.name) + 1 || 99));
  // Until the list loads nothing is picked; then the first fixed category («أكل» in the shop).
  const categoryId = form.categoryId || (cats.find((c) => c.name === (outside ? FIXED_OUTSIDE[0] : "أكل")) ?? sorted[0])?.id || "";
  const amountPt = toPt(form.amount);
  // Only cash can come out of the drawer; until the list loads, the default «cash» counts as cash.
  const isCash = !outside || (methods.find((m) => m.id === form.method)?.isCash ?? form.method === "cash");
  const cashNow = isCash && form.fromCash === "cash";
  const badDay = !cashNow && (!form.day || form.day > today);
  // Cash taken while no session is open would be counted in no drawer, like the drawer's own «مصروف» button, which shows only when open.
  const drawerShut = drawer.data?.open === false;
  const billing = outside && !!form.workOrderId && form.bill;
  const billPt = billing ? toPt(form.billPrice) || amountPt : 0;
  const ready = !!categoryId && amountPt > 0 && (categoryId !== NEW || form.newName.trim().length >= 2) && !badDay && !(cashNow && drawerShut);

  async function save() {
    let catId = categoryId;
    if (catId === NEW) {
      const c = await run(() => api<{ id: string }>("/expense-categories", { method: "POST", body: { name: form.newName.trim(), outside } }));
      if (!c) return;
      catId = c.id;
      setForm({ ...form, categoryId: catId, newName: "" }); // a retry after a failed expense save must not add the category twice
    }
    // From the drawer: always now. Outside the drawer: today is omitted, a past day is sent at 10:00 UTC, the same Cairo day.
    const spentAt = cashNow || form.day === today ? undefined : `${form.day}T10:00:00.000Z`;
    const extra = outside ? { paymentMethodId: form.method, workOrderId: form.workOrderId || undefined, supplier: form.supplier.trim() || undefined, billPricePt: billing ? billPt : undefined } : {};
    const r = await run(() => api("/expenses", { method: "POST", body: { id, categoryId: catId, amountPt, spentAt, fromCash: cashNow, paidBy: form.paidBy.trim() || undefined, notes: form.notes.trim() || undefined, ...extra } }),
      `اتسجل المصروف${cashNow ? " واتخصم من الصندوق" : ""}${billing ? " واتحسب على العميل" : ""}.`);
    if (r) onClose();
  }

  const methodLabel = methods.find((m) => m.id === form.method)?.label ?? "";
  return (
    <Dialog open onClose={onClose} title={outside ? (workOrder ? `مصروف برا على أمر شغل ${f.s(workOrder.number)}` : "إضافة مصروف خارج المحل") : "إضافة مصروف للمحل"}
      footer={<><Button onClick={onClose}>رجوع</Button><Button variant="primary" type="submit" form={formId} disabled={busy || !ready}>حفظ المصروف</Button></>}>
      <form id={formId} className="form-grid" style={{ ["--cols" as string]: 2, alignItems: "start" }} onSubmit={submitWith(once, save)}>
        <Field label="البند" required>
          <Select value={categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
            {sorted.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            {catsQ.data && <option value={NEW}>+ بند جديد</option>}
          </Select>
        </Field>
        {categoryId === NEW && <Field label="اسم البند الجديد" required><Input value={form.newName} autoFocus maxLength={60} onChange={(e) => setForm({ ...form, newName: e.target.value })} placeholder={outside ? "مثال: ونش" : "مثال: إنترنت"} /></Field>}
        <Field label="المبلغ" required><Input num type="number" min={0} step="any" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
        {outside && <Field label="الورشة أو المحل" hint="اللي اتدفعله، زي ورشة الخراطة."><Input value={form.supplier} maxLength={100} onChange={(e) => setForm({ ...form, supplier: e.target.value })} /></Field>}
        {outside && <Field label="على عربية" className="span-all" hint={workOrder ? undefined : "اختياري. العربيات اللي في الورشة دلوقتي."}>
          {workOrder ? <span className="cell-main" style={{ lineHeight: "40px" }}>أمر شغل <span className="num">{f.s(workOrder.number)}</span></span>
            : <Select value={form.workOrderId} onChange={(e) => setForm({ ...form, workOrderId: e.target.value, bill: e.target.value ? form.bill : false })}>
              <option value="">مش على عربية</option>
              {wos.map((w) => <option key={w.id} value={w.id}>{f.s(w.number)} · {w.customer.name}{w.vehicle ? ` · ${carName(w.vehicle)}` : ""}</option>)}
            </Select>}
        </Field>}
        {outside && form.workOrderId && <div className="span-all stack" style={{ gap: 8 }}>
          <Switch checked={form.bill} onChange={(bill) => setForm({ ...form, bill })}>تتحسب على العميل</Switch>
          {form.bill && <Field label="تتحسب على العميل بـ" hint="بتنزل سطر «خدمات» على أمر الشغل. فاضي = نفس المبلغ.">
            <Input num type="number" min={0} step="any" value={form.billPrice} placeholder={form.amount || "0"} onChange={(e) => setForm({ ...form, billPrice: e.target.value })} />
          </Field>}
        </div>}
        {outside && <Field label="اتدفعت إزاي">
          <Select value={form.method} onChange={(e) => { const method = e.target.value; setForm({ ...form, method, fromCash: (methods.find((m) => m.id === method)?.isCash ?? false) ? "cash" : "outside" }); }}>
            {!methods.some((m) => m.id === form.method) && <option value={form.method}>كاش</option>}
            {methods.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </Select>
        </Field>}
        {isCash ? <Field label={outside ? "خرجت منين" : "اتدفع إزاي"} className="span-all" hint={cashNow ? (drawerShut ? <span style={{ color: "var(--bad)", fontWeight: 600 }}>الصندوق مقفول. افتح اليومية الأول من «صندوق الكاش».</span> : "بيتخصم من درج الكاش النهارده.") : outside ? "من جيب صاحب المحل مثلًا. الدرج مش بيتأثر." : "تحويل أو فيزا أو من جيب صاحب المحل. الدرج مش بيتأثر."}>
          <Segmented label={outside ? "خرجت منين" : "اتدفع إزاي"} value={form.fromCash} onChange={(v) => setForm({ ...form, fromCash: v })} options={[{ value: "cash", label: outside ? "خزنة المحل" : "من الصندوق" }, { value: "outside", label: outside ? "من برا الخزنة" : "من برا الصندوق" }]} />
        </Field> : <p className="hint-line span-all">اللي بيتدفع {methodLabel} مش بيعدّي على خزنة المحل.</p>}
        {!cashNow && <Field label="التاريخ" required hint={badDay ? <span style={{ color: "var(--bad)", fontWeight: 600 }}>{form.day ? "التاريخ لسه مجاش." : "اختار يوم الدفع."}</span> : undefined}>
          <Input type="date" max={today} value={form.day} onChange={(e) => setForm({ ...form, day: e.target.value })} />
        </Field>}
        <Field label="دفعها مين"><Input value={form.paidBy} maxLength={60} onChange={(e) => setForm({ ...form, paidBy: e.target.value })} /></Field>
        <Field label="ملاحظة" className={cashNow ? "span-all" : undefined}><Input value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </form>
    </Dialog>
  );
}

/** One month's tiles and list. Keyed by month, so switching months never shows the last month's numbers under the new title. */
function MonthView({ from, to, label, outside }: { from: string; to: string; label: string; outside: boolean }) {
  const f = useFmt();
  // shortcut: GET /expenses returns at most 500 rows; a month has far fewer. Sum on the server if a month ever comes near that.
  const list = useApi<CostRow[]>(`/expenses?from=${from}&to=${to}`);
  // Each screen lists only its own kind: «أكل» exists in both, so filter before grouping by name.
  const rows = (list.data ?? []).filter((r) => r.outside === outside);
  const byCat = new Map<string, number>();
  for (const r of rows) byCat.set(r.category, (byCat.get(r.category) ?? 0) + r.e.amountPt);
  const fixed = fixedOf(outside);
  const tiles = [...fixed, ...[...byCat.keys()].filter((n) => !fixed.includes(n)).sort()];
  const totalPt = rows.reduce((a, r) => a + r.e.amountPt, 0);
  const cashPt = rows.reduce((a, r) => a + (r.e.fromCash ? r.e.amountPt : 0), 0);
  const billedPt = rows.reduce((a, r) => a + (r.billedPt ?? 0), 0);
  if (!list.data) return <PageState loading={list.loading} error={list.error} onRetry={list.reload} />;
  return (
    <>
      {/* Outside: four fixed tiles, so a quarter each keeps one full row on a wide screen (no grey leftover cells). */}
      <div className="strip" style={{ gap: 1, background: "var(--line)", ...(outside && { gridTemplateColumns: "repeat(auto-fit, minmax(max(140px, calc(25% - 1px)), 1fr))" }) }}>
        {tiles.map((n) => (
          <div key={n} className="strip__cell" style={{ borderInlineStart: 0, background: "var(--surface)" }}>
            <span className="strip__label">{n}</span>
            <span className="strip__value" style={byCat.get(n) ? undefined : { color: "var(--text-muted)" }}><Money pt={byCat.get(n) ?? 0} /></span>
          </div>
        ))}
        {/* Last in the markup, first on screen: the phone rule that widens a lone last cell then never splits the tiles. */}
        <div className="strip__cell fin-kpi--net" style={{ gridColumn: "1 / -1", borderInlineStart: 0, order: -1 }}>
          <span className="strip__label">إجمالي مصاريف {outside ? "برا " : ""}{label}</span>
          <span className="strip__value" style={{ fontSize: "2.25rem", fontWeight: 700, lineHeight: 1.15 }}><Money pt={totalPt} /></span>
          <span className="strip__note">{outside ? "من الخزنة" : "من الصندوق"} <Money pt={cashPt} /> · {outside ? "من برا الخزنة" : "من برا الصندوق"} <Money pt={totalPt - cashPt} />{outside && billedPt > 0 && <> · اتحسب على العملاء <Money pt={billedPt} /></>}</span>
        </div>
      </div>

      <Panel title={`مصاريف ${outside ? "برا " : ""}${label}`} flush>
        {rows.length ? (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>التاريخ</th><th>البند</th>{outside && <><th>العربية</th><th>الورشة أو المحل</th></>}<th className="num">المبلغ</th><th>اتدفع</th>{outside && <th>على العميل</th>}<th>دفعها مين</th><th>ملاحظة</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.e.id}>
                  <td className="num">{f.date(r.e.spentAt)}</td>
                  <td style={{ fontWeight: 700 }}>{r.category}</td>
                  {outside && <>
                    <td>{r.e.workOrderId && r.workOrderNumber != null ? <Link to={`/work-orders/${r.e.workOrderId}`} className="link num">{f.s(r.workOrderNumber)}</Link> : NONE}</td>
                    <td>{r.e.supplier || NONE}</td>
                  </>}
                  <td className="num" style={{ fontWeight: 700 }}><Money pt={r.e.amountPt} cur={false} /></td>
                  <td>{outside ? paidWay(r) : r.e.fromCash ? <Badge>من الصندوق</Badge> : <Badge tone="outline">من برا الصندوق</Badge>}</td>
                  {outside && <td className="num">{r.billedPt != null ? <Money pt={r.billedPt} cur={false} /> : NONE}</td>}
                  <td>{r.e.paidBy || NONE}</td>
                  <td className="muted">{r.e.notes ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        ) : <EmptyState icon={<Receipt />} title={`مفيش مصاريف متسجلة في ${label}`} body={outside ? "سجّل الخراطة والمواصلات والأكل أول بأول، واربطها بالعربية لو اتصرفت عليها." : "سجّل الإيجار والكهربا والأكل أول بأول، عشان ربح الشهر يطلع مظبوط."} />}
      </Panel>
    </>
  );
}
