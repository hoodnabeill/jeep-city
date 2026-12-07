/** مصاريف المحل: the shop's running costs (rent, electricity, water, food, drinks and custom categories) by month (phase J). */
import { useId, useState } from "react";
import { ChevronLeft, ChevronRight, Plus, Receipt } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, Field, IconButton, Input, Money, Panel, Segmented, Select, useDigits, useFmt } from "@jc/ui";
import { cairoDay, toPt, uuidv7 } from "@jc/core";
import { PageHead, PageState } from "../shell/Shell";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import { NONE, submitWith, useBusy } from "./StaffEntry";

/** The five fixed categories (migration 0016) come first, in this order; custom ones follow. */
const FIXED = ["إيجار", "كهربا", "مياه", "أكل", "مشروبات"];
const NEW = "__new";
type Cat = { id: string; name: string };
type Row = { e: { id: string; amountPt: number; spentAt: string; paidBy: string | null; notes: string | null; fromCash: boolean }; category: string };
type Form = { id: string; categoryId: string; newName: string; amount: string; fromCash: "cash" | "outside"; day: string; paidBy: string; notes: string };

const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const shift = (m: string, by: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);

export function ShopCosts() {
  const { digits } = useDigits();
  const run = useAction();
  const today = cairoDay(), thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const from = `${month}-01`, to = lastDay(month);
  const cats = useApi<Cat[]>("/expense-categories");
  const drawer = useApi<{ open: boolean }>("/cash/current");
  // `id`: the form id, made when the dialog opens and kept until a save succeeds, so an offline retry is saved once (phase F).
  const [form, setForm] = useState<Form | null>(null);
  const [busy, once] = useBusy();
  const formId = useId();
  const label = new Intl.DateTimeFormat(`ar-EG-u-nu-${digits}`, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${from}T00:00:00Z`));

  const open = () => {
    const food = (cats.data ?? []).find((c) => c.name === "أكل") ?? cats.data?.[0];
    setForm({ id: uuidv7(), categoryId: food?.id ?? NEW, newName: "", amount: "", fromCash: "cash", day: today, paidBy: "", notes: "" });
  };
  const amountPt = form ? toPt(form.amount) : 0;
  const cashNow = form?.fromCash === "cash";
  const badDay = !!form && !cashNow && (!form.day || form.day > today);
  // Cash taken while no session is open would be counted in no drawer, like the drawer's own «مصروف» button, which shows only when open.
  const drawerShut = drawer.data?.open === false;
  const ready = !!form && amountPt > 0 && (form.categoryId !== NEW || form.newName.trim().length >= 2) && !badDay && !(cashNow && drawerShut);

  async function save() {
    if (!form) return;
    let categoryId = form.categoryId;
    if (categoryId === NEW) {
      const c = await run(() => api<{ id: string }>("/expense-categories", { method: "POST", body: { name: form.newName.trim() } }));
      if (!c) return;
      categoryId = c.id;
      setForm({ ...form, categoryId, newName: "" }); // a retry after a failed expense save must not add the category twice
    }
    // From the drawer: always now. Outside the drawer: today is omitted, a past day is sent at 10:00 UTC, the same Cairo day.
    const spentAt = cashNow || form.day === today ? undefined : `${form.day}T10:00:00.000Z`;
    const r = await run(() => api("/expenses", { method: "POST", body: { id: form.id, categoryId, amountPt, spentAt, fromCash: cashNow, paidBy: form.paidBy.trim() || undefined, notes: form.notes.trim() || undefined } }),
      cashNow ? "اتسجل المصروف واتخصم من الصندوق." : "اتسجل المصروف.");
    if (r) setForm(null);
  }

  return (
    <div className="stack bo">
      <PageHead title="مصاريف المحل" sub="الإيجار والكهربا والمياه والأكل والمشروبات وأي بند تاني. كل مصروف بيدخل في ربح شهره."
        actions={<>
          <div className="row" style={{ gap: 4 }}>
            <IconButton label="الشهر اللي فات" onClick={() => setMonth(shift(month, -1))}><ChevronRight /></IconButton>
            <Input type="month" value={month} max={thisMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="الشهر" style={{ width: 170 }} />
            <IconButton label="الشهر اللي بعده" disabled={month >= thisMonth} onClick={() => setMonth(shift(month, 1))}><ChevronLeft /></IconButton>
          </div>
          <Button variant="primary" icon={<Plus />} disabled={!cats.data} onClick={open}>إضافة مصروف</Button>
        </>} />

      <MonthView key={month} from={from} to={to} label={label} />

      <Dialog open={!!form} onClose={() => setForm(null)} title="إضافة مصروف للمحل"
        footer={<><Button onClick={() => setForm(null)}>رجوع</Button><Button variant="primary" type="submit" form={formId} disabled={busy || !ready}>حفظ المصروف</Button></>}>
        {form && <form id={formId} className="form-grid" style={{ ["--cols" as string]: 2 }} onSubmit={submitWith(once, save)}>
          <Field label="البند" required>
            <Select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
              {[...(cats.data ?? [])].sort((a, b) => (FIXED.indexOf(a.name) + 1 || 99) - (FIXED.indexOf(b.name) + 1 || 99)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              <option value={NEW}>+ بند جديد</option>
            </Select>
          </Field>
          {form.categoryId === NEW && <Field label="اسم البند الجديد" required><Input value={form.newName} autoFocus maxLength={60} onChange={(e) => setForm({ ...form, newName: e.target.value })} placeholder="مثال: إنترنت" /></Field>}
          <Field label="المبلغ" required><Input num type="number" min={0} step="any" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          <Field label="اتدفع إزاي" className="span-all" hint={cashNow ? (drawerShut ? <span style={{ color: "var(--bad)", fontWeight: 600 }}>الصندوق مقفول. افتح اليومية الأول من «صندوق الكاش».</span> : "بيتخصم من درج الكاش النهارده.") : "تحويل أو فيزا أو من جيب صاحب المحل. الدرج مش بيتأثر."}>
            <Segmented label="اتدفع إزاي" value={form.fromCash} onChange={(v) => setForm({ ...form, fromCash: v })} options={[{ value: "cash", label: "من الصندوق" }, { value: "outside", label: "من برا الصندوق" }]} />
          </Field>
          {!cashNow && <Field label="التاريخ" required hint={badDay ? <span style={{ color: "var(--bad)", fontWeight: 600 }}>{form.day ? "التاريخ لسه مجاش." : "اختار يوم الدفع."}</span> : undefined}>
            <Input type="date" max={today} value={form.day} onChange={(e) => setForm({ ...form, day: e.target.value })} />
          </Field>}
          <Field label="دفعها مين"><Input value={form.paidBy} maxLength={60} onChange={(e) => setForm({ ...form, paidBy: e.target.value })} /></Field>
          <Field label="ملاحظة" className={cashNow ? undefined : "span-all"}><Input value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        </form>}
      </Dialog>
    </div>
  );
}

/** One month's tiles and list. Keyed by month, so switching months never shows the last month's numbers under the new title. */
function MonthView({ from, to, label }: { from: string; to: string; label: string }) {
  const f = useFmt();
  // shortcut: GET /expenses returns at most 500 rows; a month has far fewer. Sum on the server if a month ever comes near that.
  const list = useApi<Row[]>(`/expenses?from=${from}&to=${to}`);
  const rows = list.data ?? [];
  const byCat = new Map<string, number>();
  for (const r of rows) byCat.set(r.category, (byCat.get(r.category) ?? 0) + r.e.amountPt);
  const tiles = [...FIXED, ...[...byCat.keys()].filter((n) => !FIXED.includes(n)).sort()];
  const totalPt = rows.reduce((a, r) => a + r.e.amountPt, 0);
  const cashPt = rows.reduce((a, r) => a + (r.e.fromCash ? r.e.amountPt : 0), 0);
  if (!list.data) return <PageState loading={list.loading} error={list.error} onRetry={list.reload} />;
  return (
    <>
      <div className="strip" style={{ gap: 1, background: "var(--line)" }}>
        <div className="strip__cell fin-kpi--net" style={{ gridColumn: "1 / -1", borderInlineStart: 0 }}>
          <span className="strip__label">إجمالي مصاريف {label}</span>
          <span className="strip__value" style={{ fontSize: "2.25rem", fontWeight: 700, lineHeight: 1.15 }}><Money pt={totalPt} /></span>
          <span className="strip__note">من الصندوق <Money pt={cashPt} /> · من برا الصندوق <Money pt={totalPt - cashPt} /></span>
        </div>
        {tiles.map((n) => (
          <div key={n} className="strip__cell" style={{ borderInlineStart: 0, background: "var(--surface)" }}>
            <span className="strip__label">{n}</span>
            <span className="strip__value" style={byCat.get(n) ? undefined : { color: "var(--text-muted)" }}><Money pt={byCat.get(n) ?? 0} /></span>
          </div>
        ))}
      </div>

      <Panel title={`مصاريف ${label}`} flush>
        {rows.length ? (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>التاريخ</th><th>البند</th><th className="num">المبلغ</th><th>اتدفع</th><th>دفعها مين</th><th>ملاحظة</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.e.id}>
                  <td className="num">{f.date(r.e.spentAt)}</td>
                  <td style={{ fontWeight: 700 }}>{r.category}</td>
                  <td className="num" style={{ fontWeight: 700 }}><Money pt={r.e.amountPt} cur={false} /></td>
                  <td>{r.e.fromCash ? <Badge>من الصندوق</Badge> : <Badge tone="outline">من برا الصندوق</Badge>}</td>
                  <td>{r.e.paidBy || NONE}</td>
                  <td className="muted">{r.e.notes ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        ) : <EmptyState icon={<Receipt />} title={`مفيش مصاريف متسجلة في ${label}`} body="سجّل الإيجار والكهربا والأكل أول بأول، عشان ربح الشهر يطلع مظبوط." />}
      </Panel>
    </>
  );
}
