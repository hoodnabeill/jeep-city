/** المرتبات: the monthly salary sheet. The rows are the payroll report (the same numbers print and Excel use); paying and cancelling go through the server. */
import { useId, useState } from "react";
import { Banknote, FileSpreadsheet, Printer } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, Field, Input, Money, Panel, Switch, useFmt, useToast } from "@jc/ui";
import { salaryLine, toPt, uuidv7 } from "@jc/core";
import { PageHead, PageState } from "../shell/Shell";
import { api, isQueued } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import { go, Link } from "../lib";
import { downloadCsv, type ReportData } from "./Reports";
import { NONE, submitWith, today, useBusy } from "./StaffEntry";

type Row = {
  employeeId: string; name: string; job: string; basePt: number; bonusPt: number; deductionPt: number; monthAdvancePt: number; owedPt: number;
  advancePt: number; debtPt: number; netPt: number; paymentId: string | null; paidAt: string | null; changedAfterPay: number; owedAfterPt: number;
};

/** A month figure of 0 is a dash, like السلف والمصروفات, so the rows with money stand out. */
const fig = (pt: number) => (pt ? <Money pt={pt} /> : NONE);
const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);

function TRow({ label, pt, sub, strong, rule }: { label: string; pt: number; sub?: boolean; strong?: boolean; rule?: boolean }) {
  return <div className={`totals__row${sub ? " sub" : ""}${strong ? " strong" : ""}${rule ? " rule" : ""}`}><span>{label}</span><Money pt={pt} cur={false} /></div>;
}

/** The pay dialog: the breakdown, the two editable deductions, and the live net from the same rule the server checks with. */
function PayDialog({ row, month, onClose, onSaved }: { row: Row; month: string; onClose: () => void; onSaved: () => void }) {
  const run = useAction();
  const toast = useToast();
  const [d, setD] = useState({ advance: String(row.advancePt / 100), debt: "0", date: today(), note: "", fromCash: true });
  const [formId] = useState(uuidv7); // made when the dialog opens: a retry after a lost answer pays once (phase F)
  const [busy, once] = useBusy();
  const htmlId = useId();
  const advancePt = d.advance.trim() === "" ? 0 : toPt(d.advance), debtPt = d.debt.trim() === "" ? 0 : toPt(d.debt);
  const line = Number.isFinite(advancePt + debtPt)
    ? salaryLine({ basePt: row.basePt, bonusPt: row.bonusPt, deductionPt: row.deductionPt, advancePt, debtPt, owedPt: row.owedPt })
    : { netPt: 0, error: "اكتب المبلغ بالأرقام." };
  // The installment cap: what he owes after the advance deduction (the same limit salaryLine checks).
  const debtMax = Math.max(row.owedPt - (Number.isFinite(advancePt) ? advancePt : 0), 0);
  const badDate = !d.date || d.date > today();

  async function pay() {
    const r = await run(() => api<{ id: string; netPt: number }>("/staff/salaries", { method: "POST", body: { id: formId, netPt: line.netPt, employeeId: row.employeeId, month, advancePt, debtPt, paidAt: d.date, fromCash: d.fromCash, note: d.note.trim() || undefined } }));
    if (!r) return;
    if (isQueued(r)) { onSaved(); return; } // kept on this device: the server checks the net when it arrives
    // The server recomputes bonuses and deductions: a movement added after the page loaded changes the net, so say so.
    if (r.netPt === line.netPt) toast(`اتقبض مرتب ${row.name}.`, "ok");
    else toast(<>اتقبض مرتب {row.name} بصافي <Money pt={r.netPt} />، اتغيّر من آخر تحميل.</>, "warn");
    onSaved();
  }

  return (
    <Dialog open onClose={onClose} title={`قبض مرتب ${row.name}`}
      footer={<><Button onClick={onClose}>رجوع</Button><Button variant="primary" type="submit" form={htmlId} disabled={busy || !!line.error || badDate}>قبض</Button></>}>
      <form id={htmlId} onSubmit={submitWith(once, pay)} className="stack" style={{ gap: 16 }}>
        <div className="totals">
          <div className="totals__rows">
            <TRow label="الأساسي" pt={row.basePt} strong />
            <TRow label="+ الحوافز" pt={row.bonusPt} sub />
            <TRow label="− الخصومات" pt={row.deductionPt} sub />
            <TRow label="− خصم السلف" pt={Number.isFinite(advancePt) ? advancePt : 0} sub />
            <TRow label="− قسط المديونية" pt={Number.isFinite(debtPt) ? debtPt : 0} sub />
          </div>
          <div className="totals__due">
            <span className="totals__due-label"><span>الصافي</span></span>
            {/* An invalid net is not an amount to pay: a dash, and the reason under the fields. */}
            <span className="totals__due-value" style={line.error ? { color: "var(--rail-muted)" } : undefined}>{line.error ? "—" : <Money pt={line.netPt} />}</span>
          </div>
        </div>
        {/* The error sits right under the two money fields, so on a phone sheet it shows next to the field being typed in. */}
        <div className="form-grid" style={{ ["--cols" as string]: 2, alignItems: "start" }}>
          <Field label="خصم السلف" hint={<>عليه دلوقتي <Money pt={row.owedPt} /></>}><Input num value={d.advance} onChange={(e) => setD({ ...d, advance: e.target.value })} /></Field>
          <Field label="قسط المديونية" hint={<>أقصاه <Money pt={debtMax} /></>}><Input num value={d.debt} onChange={(e) => setD({ ...d, debt: e.target.value })} /></Field>
        </div>
        {line.error && <p role="alert" className="hint-line" style={{ color: "var(--bad)", fontWeight: 600, marginTop: -8 }}>{line.error}</p>}
        <div className="form-grid" style={{ ["--cols" as string]: 2, alignItems: "start" }}>
          <Field label="التاريخ" hint={badDate ? <span style={{ color: "var(--bad)", fontWeight: 600 }}>{d.date ? "التاريخ لسه مجاش." : "اختار تاريخ القبض."}</span> : undefined}>
            <Input type="date" max={today()} value={d.date} onChange={(e) => setD({ ...d, date: e.target.value })} />
          </Field>
          <Field label="ملاحظة"><Input value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} /></Field>
        </div>
        <Switch checked={d.fromCash} onChange={(v) => setD({ ...d, fromCash: v })}>خرج من خزنة المحل</Switch>
      </form>
    </Dialog>
  );
}

export function StaffSalaries() {
  const f = useFmt();
  const run = useAction();
  const [month, setMonth] = useState(today().slice(0, 7));
  const from = `${month}-01`, to = lastDay(month);
  const q = useApi<ReportData>(`/reports/payroll?from=${from}&to=${to}`);
  const [paying, setPaying] = useState<Row | null>(null);
  const [cancelling, setCancelling] = useState<Row | null>(null);
  const [cancelBusy, onceCancel] = useBusy();
  const r = q.data;
  const rows = (r?.rows ?? []) as unknown as Row[];
  const t = r?.totals ?? {};
  const thisMonth = today().slice(0, 7);
  // A month that has not come yet can't be paid (the server refuses it), so its rows offer no «قبض».
  const future = month > thisMonth;

  async function cancel() {
    if (await run(() => api(`/staff/salaries/${cancelling!.paymentId}/reverse`, { method: "POST", body: {} }), "اتلغى القبض.")) { setCancelling(null); q.reload(); }
  }

  return (
    <div className="sal bo">
      <PageHead title="المرتبات" hint="كشف مرتبات الشهر: الأساسي والحوافز والخصومات وخصم السلف، والصافي اللي بيخرج من الخزنة."
        actions={<>
          <Input type="month" className="sal__month" max={thisMonth} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="الشهر" />
          <Button icon={<FileSpreadsheet />} disabled={!r} onClick={() => r && downloadCsv(r, from, to)}>Excel</Button>
          <Button icon={<Printer />} disabled={!r} onClick={() => go(`/print/report/payroll?from=${from}&to=${to}`)}>طباعة / PDF</Button>
        </>} />
      {!r ? <PageState loading={q.loading} error={q.error} onRetry={q.reload} /> : !rows.length ? (
        <EmptyState icon={<Banknote />} title="مفيش مرتبات للشهر ده. حدّد المرتب الأساسي من ملف كل موظف." />
      ) : (
        <Panel flush footer={<span className="hint-line">{r.note}</span>}>
          <div className="table-wrap"><table className="table">
            <thead><tr>
              <th>الاسم</th><th>الوظيفة</th><th className="num">الأساسي</th><th className="num">الحوافز</th><th className="num">الخصومات</th><th className="num">خصم السلف</th><th className="num">قسط المديونية</th>
              <th className="num">الصافي</th><th>الحالة</th><th className="num">عليه بعد المرتب</th><th />
            </tr></thead>
            <tbody>{rows.map((w) => (
              <tr key={w.employeeId}>
                {/* A floor for the name: the nowrap money columns would squeeze it to one word per line (phone cards ignore it). */}
                <td className="cell-main"><Link to={`/staff/employee/${w.employeeId}`}>{w.name}</Link></td>
                {/* On a phone card the job is a muted line under the name, and a zero month figure is left out. */}
                <td className={w.job ? "sub-sm" : "hide-sm"}>{w.job || NONE}</td>
                <td className="num"><Money pt={w.basePt} /></td>
                <td className={w.bonusPt ? "num" : "num hide-sm"}>{fig(w.bonusPt)}</td>
                <td className={w.deductionPt ? "num" : "num hide-sm"}>{fig(w.deductionPt)}</td>
                <td className={w.advancePt ? "num" : "num hide-sm"}>{fig(w.advancePt)}</td>
                <td className={w.debtPt ? "num" : "num hide-sm"}>{fig(w.debtPt)}</td>
                <td className="num"><Money pt={w.netPt} strong /></td>
                <td>
                  {w.paymentId ? <Badge tone="ok" dot>اتقبض {w.paidAt ? f.date(w.paidAt) : ""}</Badge> : <Badge dot>لسه</Badge>}
                  {w.changedAfterPay ? <> <Badge tone="warn" dot>فيه حركة بعد القبض</Badge></> : null}
                </td>
                <td className="num"><Money pt={w.owedAfterPt} /></td>
                <td>{w.paymentId
                  ? <Button size="sm" variant="ghost" className="btn--bad" onClick={() => setCancelling(w)}>إلغاء القبض</Button>
                  : future ? null : <Button size="sm" onClick={() => setPaying(w)}>قبض</Button>}</td>
              </tr>
            ))}</tbody>
            <tfoot><tr>
              <td style={{ fontWeight: 700 }}>الإجمالي</td><td />
              <td className="num" style={{ fontWeight: 700 }}><Money pt={t.basePt ?? 0} /></td>
              {/* Like the rows: a zero total is a dash, and it is left off the phone totals card. */}
              {(["bonusPt", "deductionPt", "advancePt", "debtPt"] as const).map((k) => <td key={k} className={t[k] ? "num" : "num hide-sm"} style={{ fontWeight: 700 }}>{fig(t[k] ?? 0)}</td>)}
              <td className="num" style={{ fontWeight: 700 }}><Money pt={t.netPt ?? 0} /></td>
              <td /><td className="num" style={{ fontWeight: 700 }}><Money pt={t.owedAfterPt ?? 0} /></td><td />
            </tr></tfoot>
          </table></div>
        </Panel>
      )}
      {paying && <PayDialog row={paying} month={month} onClose={() => setPaying(null)} onSaved={() => { setPaying(null); q.reload(); }} />}
      {cancelling && (
        <Dialog open onClose={() => setCancelling(null)} title={`إلغاء قبض ${cancelling.name}`}
          footer={<><Button onClick={() => setCancelling(null)}>رجوع</Button><Button variant="danger" disabled={cancelBusy} onClick={() => onceCancel(cancel)}>إلغاء القبض</Button></>}>
          <p>المبلغ هيرجع الخزنة والخصومات هترجع على الموظف. بعدها تقدر تقبض الشهر ده من جديد.</p>
        </Dialog>
      )}
    </div>
  );
}
