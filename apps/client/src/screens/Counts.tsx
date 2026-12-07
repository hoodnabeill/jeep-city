import { useId, useState } from "react";
import { ClipboardCheck, Plus } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, Field, GRADE_LABEL, Input, Segmented, Select, useFmt, When } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { go } from "../lib";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import type { Grade } from "../data/types";
import { type ReportCol, type ReportData } from "./Reports";
import { useSubmitOnce } from "./Items";

type Scope = "free" | "all" | "category" | "location";
/** scopeTotal and scopeCounted come only for open scoped counts; closedBy is who approved. */
type CountRow = {
  id: string; status: "open" | "approved" | "cancelled"; note: string | null; createdAt: string; approvedAt: string | null; scope: Scope; scopeLabel: string | null; by: string | null; lines: number;
  scopeTotal: number | null; scopeCounted: number | null; closedBy: string | null;
};
/** Uncounted rows (open scoped counts only) have countedQtyMilli and diffMilli null; the value keys come only with cost.view. */
export type Line = {
  variantId: string; itemId: string; code: string; name: string; unit: string; location: string | null; grade: Grade | null; barcode: string | null; inScope: boolean;
  systemQtyMilli: number; countedQtyMilli: number | null; diffMilli: number | null; diffValuePt?: number; stockValuePt?: number;
};
export type Count = Omit<CountRow, "by" | "lines" | "scopeTotal" | "scopeCounted" | "closedBy"> & { scopeValue: string | null; createdByName: string | null; approvedByName: string | null; lines: Line[] };

export const STATUS: Record<CountRow["status"], { label: string; tone: "work" | "ok" | "neutral" }> = {
  open: { label: "مفتوح", tone: "work" }, approved: { label: "اتعتمد", tone: "ok" }, cancelled: { label: "اتلغى", tone: "neutral" },
};
const SCOPES: { value: Scope; label: string }[] = [
  { value: "all", label: "كل المخزن" }, { value: "category", label: "مجموعة" }, { value: "location", label: "رف" }, { value: "free", label: "أصناف بعينها" },
];
type View = "open" | "closed" | "all";
const VIEWS: { value: View; label: string; has: (c: CountRow) => boolean }[] = [
  { value: "open", label: "مفتوح", has: (c) => c.status === "open" }, { value: "closed", label: "اتقفل", has: (c) => c.status !== "open" }, { value: "all", label: "الكل", has: () => true },
];
export const scopeText = (c: { scope: Scope; scopeLabel: string | null }) =>
  c.scope === "all" ? "كل المخزن" : c.scope === "category" ? `مجموعة: ${c.scopeLabel ?? "—"}` : c.scope === "location" ? `رف: ${c.scopeLabel ?? "—"}` : "أصناف بعينها";
export const cairoToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });

/** The count sheet as report data: the same columns on the print and in Excel. blind drops the system, difference and value columns. */
export function countReport(d: Count, blind = false): ReportData {
  const value = d.lines.some((l) => l.diffValuePt !== undefined || l.stockValuePt !== undefined);
  const columns: ReportCol[] = [
    { key: "location", label: "المكان", type: "text" }, { key: "code", label: "الكود", type: "text" },
    { key: "name", label: "الصنف", type: "text" }, { key: "grade", label: "الجودة", type: "text" },
    ...(blind ? [] : [{ key: "system", label: "في السيستم", type: "qty" } as const]),
    { key: "counted", label: "المعدود", type: "qty" },
    ...(blind ? [] : [{ key: "diff", label: "الفرق", type: "qty" } as const, ...(value ? [{ key: "value", label: "قيمة الفرق", type: "money" } as const] : [])]),
  ];
  const rows = d.lines.map((l) => ({
    location: l.location, code: l.code, name: l.inScope ? l.name : `${l.name} (مش من نطاق الجرد)`, grade: l.grade ? GRADE_LABEL[l.grade] : null,
    system: l.systemQtyMilli, counted: l.countedQtyMilli, diff: l.diffMilli, value: l.diffValuePt ?? null,
  }));
  return { title: d.note ?? "جرد", columns, rows };
}

export function StockCounts() {
  const f = useFmt();
  const run = useAction();
  const list = useApi<CountRow[]>("/stock-counts");
  // Opens on «مفتوح» while any count is open; derived, so a live reload never undoes the user's pick.
  const [picked, setView] = useState<View | null>(null);
  const view = picked ?? (list.data?.some((c) => c.status === "open") ? "open" : "all");
  const rows = (list.data ?? []).filter(VIEWS.find((v) => v.value === view)!.has);
  const [start, setStart] = useState<{ scope: Scope; value: string; note: string; named: boolean } | null>(null);
  const cats = useApi<{ id: string; name: string }[]>(start?.scope === "category" ? "/item-categories" : null);
  const shelves = useApi<string[]>(start?.scope === "location" ? "/items/locations" : null);
  /** The name follows the scope until the user types one of their own. */
  const pick = (scope: Scope, value: string) => setStart((s) => {
    if (!s) return s;
    const label = scope === "all" ? "كل المخزن " : scope === "category" ? `مجموعة ${cats.data?.find((c) => c.id === value)?.name ?? ""} ` : scope === "location" ? `رف ${value} ` : "";
    return { ...s, scope, value, note: s.named ? s.note : `جرد ${label}${f.date(cairoToday())}`.replace(/\s+/g, " ") };
  });
  const options = start?.scope === "category" ? (cats.data ?? []).map((c) => ({ v: c.id, l: c.name })) : (shelves.data ?? []).map((s) => ({ v: s, l: s }));
  const needsValue = start?.scope === "category" || start?.scope === "location";
  const startOk = !!start?.note.trim() && (!needsValue || !!start?.value);
  const startForm = useId();
  const { saving, submit } = useSubmitOnce();
  return (
    <div>
      <PageHead title="الجرد" sub="اعمل جرد للمخزن كله أو لمجموعة أو لرف: امسح الملصقات أو اكتب العدد، والإدارة تعتمد الفروق."
        actions={<Button variant="primary" icon={<Plus />} onClick={() => setStart({ scope: "free", value: "", note: `جرد ${f.date(cairoToday())}`, named: false })}>جرد جديد</Button>} />
      <PageState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} />
      {list.data && !list.data.length && <EmptyState icon={<ClipboardCheck />} title="مفيش جرد لسه" body="ابدأ بجرد رف واحد: «جرد جديد» واختار الرف." />}
      {!!list.data?.length && <>
        <div className="toolbar">
          <Segmented label="عرض الجرد" value={view} onChange={setView} options={VIEWS.map((v) => ({ value: v.value, label: <>{v.label} <span className="cnt-n">{f.n(list.data!.filter(v.has).length)}</span></> }))} />
        </div>
        {!rows.length ? (view === "open" ? <EmptyState icon={<ClipboardCheck />} title="مفيش جرد مفتوح." body="ابدأ جرد جديد." /> : <EmptyState icon={<ClipboardCheck />} title="مفيش جرد اتقفل لسه." />) : (
          <div className="panel"><div className="table-wrap"><table className="table cnt-list">
            <thead><tr><th>الجرد</th><th>النطاق</th><th>الحالة</th><th>التقدّم</th><th>بدأه</th><th>التاريخ</th></tr></thead>
            <tbody>{rows.map((c) => (
              <tr key={c.id} className="is-clickable" tabIndex={0} onClick={() => go(`/stock-counts/${c.id}`)} onKeyDown={(e) => e.key === "Enter" && go(`/stock-counts/${c.id}`)}>
                <td className="cell-main">{c.note}</td>
                <td className="cnt-list__scope">{scopeText(c)}</td>
                <td className="cnt-list__status"><Badge tone={STATUS[c.status].tone} dot>{STATUS[c.status].label}</Badge></td>
                <td className="cnt-list__prog">{c.status === "approved" ? <>اعتمده {c.closedBy ?? "—"}</>
                  : c.status === "cancelled" ? "—"
                  : c.scopeTotal !== null ? <>
                    <span>اتعدّ <span className="num">{f.n(c.scopeCounted ?? 0)}</span> من <span className="num">{f.n(c.scopeTotal)}</span></span>
                    <span className="cnt-bar" aria-hidden><i style={{ inlineSize: `${c.scopeTotal ? ((c.scopeCounted ?? 0) / c.scopeTotal) * 100 : 0}%` }} /></span>
                  </> : <>اتعدّ <span className="num">{f.n(c.lines)}</span></>}</td>
                <td className="hide-sm">{c.by ?? "—"}</td>
                <td className="hide-sm"><When iso={c.createdAt} /></td>
              </tr>
            ))}</tbody>
          </table></div></div>
        )}
      </>}
      <Dialog open={start !== null} onClose={() => setStart(null)} title="جرد جديد"
        footer={<><Button onClick={() => setStart(null)}>رجوع</Button><Button type="submit" form={startForm} variant="primary" disabled={!startOk || saving}>{saving ? "جاري البدء…" : "ابدأ الجرد"}</Button></>}>
        {start && <form id={startForm} className="stack" style={{ gap: 16 }} onSubmit={submit(startOk, async () => {
          const r = await run(() => api<{ id: string }>("/stock-counts", { method: "POST", body: { note: start.note, scope: start.scope, scopeValue: needsValue ? start.value : undefined } }));
          if (r) { setStart(null); go(`/stock-counts/${r.id}`); }
        })}>
          <Field label="هتعدّ إيه؟">
            <Segmented label="نطاق الجرد" value={start.scope} onChange={(s) => pick(s, "")} options={SCOPES} />
          </Field>
          {needsValue && (
            <Field label={start.scope === "category" ? "المجموعة" : "الرف"}
              hint={(start.scope === "category" ? cats : shelves).data && !options.length ? (start.scope === "category" ? "مفيش مجموعات أصناف لسه. ضيفها من شاشة الأصناف." : "مفيش أصناف عليها مكان تخزين لسه.") : undefined}>
              <Select aria-label={start.scope === "category" ? "المجموعة" : "الرف"} value={start.value} onChange={(e) => pick(start.scope, e.target.value)}>
                <option value="">اختار…</option>
                {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
              </Select>
            </Field>
          )}
          <p className="hint-line">{start.scope === "free"
            ? "هتعدّ الأصناف اللي تمسحها أو تكتبها بس."
            : "كل الأصناف اللي بتتخزن في النطاق ده هتظهر في الجرد، واللي متعدّش منها يفضل زي ما هو إلا لو اخترت تصفيره وقت الاعتماد."}</p>
          <Field label="اسم الجرد" hint="بيتكتب لوحده من النطاق والتاريخ، وتقدر تغيّره.">
            <Input value={start.note} onChange={(e) => setStart({ ...start, note: e.target.value, named: true })} />
          </Field>
        </form>}
      </Dialog>
    </div>
  );
}
