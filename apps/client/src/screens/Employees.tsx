/**
 * الموظفين (the list) and ملف الموظف: one file per person who works at the shop, with the base salary, the debt ledger
 * (كشف حساب المديونية, running balance) and the salaries paid. Engineers' login accounts stay under المستخدمين.
 */
import { useId, useState } from "react";
import { Banknote, HandCoins, NotebookTabs, Pencil, ReceiptText, UserPlus } from "lucide-react";
import { Badge, Button, DL, Dialog, EmptyState, Field, Input, Money, Panel, Switch, useFmt } from "@jc/ui";
import { toPt, whatsappLink } from "@jc/core";
import { PageHead, PageState } from "../shell/Shell";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import { go, Link } from "../lib";
import { approverOf, EntryDialog, KIND, ltrMonths, methodOf, NONE, shown, sourceOf, submitWith, today, useBusy, type Kind } from "./StaffEntry";

type Employee = {
  id: string; name: string; job: string | null; phone: string | null; hireDate: string | null; baseSalaryPt: number; notes: string | null; active: boolean; archivedAt: string | null;
  userId: string | null; username: string | null; technicianId: string | null; technicianName: string | null; technicianActive: boolean | null; owedPt: number;
};
/** Phase K: who approved a movement, how it was paid and whether it went through the drawer (null on old rows). */
type PaidBy = { fromCash: boolean; approvedByName: string | null; paymentMethodId: string | null; paymentMethodLabel: string | null };
type Ledger = { id: string; kind: "advance" | "debt" | "repayment"; amountPt: number; at: string; note: string | null; balancePt: number } & PaidBy;
type Salary = { id: string; month: string; netPt: number; paidAt: string; fromCash: boolean; reversalOf: string | null; reversed: boolean };
type Detail = Employee & { ledger: Ledger[]; salaries: Salary[] };
type MonthEntry = { id: string; kind: Kind; employeeId: string; amountPt: number; at: string; note: string | null } & PaidBy;

const JOBS = ["مهندس", "فني", "كهربائي", "محاسب", "عامل"];
const LEDGER_KIND = { advance: "سلفة", debt: "مديونية", repayment: "سداد" } as const;
/** 2026-11 → 2026/11, like the dates on the page (a hyphenated month also flips after Arabic text). */
const monthOf = (m: string) => m.replace("-", "/");
/**
 * The «بيشتغل على العربيات» switch: a linked technician that is on, or that is off only because the file is stopped or archived.
 * shortcut: a stopped file whose switch was also turned off shows it on, and turning the file back on brings the technician back; upgrade with a stored flag if that bites.
 */
const worksOnCars = (e: Employee) => !!e.technicianId && (!!e.technicianActive || !e.active || !!e.archivedAt);

/** Add or edit a file. Editing adds the active switch and the archive button. */
function EmployeeForm({ file, onClose, onSaved }: { file?: Employee; onClose: () => void; onSaved: (id?: string) => void }) {
  const run = useAction();
  const [d, setD] = useState({
    name: file?.name ?? "", job: file?.job ?? "", phone: file?.phone ?? "", hireDate: file?.hireDate ?? "",
    base: file ? String(file.baseSalaryPt / 100) : "", notes: file?.notes ?? "", asTechnician: file ? worksOnCars(file) : true, active: file?.active ?? true,
  });
  const [confirming, setConfirming] = useState(false);
  const [busy, once] = useBusy();
  const htmlId = useId();
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD({ ...d, [k]: v });
  const basePt = d.base.trim() === "" ? 0 : toPt(d.base);
  const bad = d.name.trim().length < 2 || !Number.isFinite(basePt) || basePt < 0;

  async function save() {
    const body = {
      name: d.name.trim(), job: d.job.trim() || null, phone: d.phone.trim() || null, hireDate: d.hireDate || null, baseSalaryPt: basePt, notes: d.notes.trim() || null,
      // An edit sends the switch only when it changed, so turning a stopped file back on also brings its technician back.
      ...(!file || d.asTechnician !== worksOnCars(file) ? { asTechnician: d.asTechnician } : {}), ...(file ? { active: d.active } : {}),
    };
    const r = await run(() => api<{ id: string }>(file ? `/employees/${file.id}` : "/employees", { method: file ? "PATCH" : "POST", body }), file ? "تم حفظ التعديل." : "تمت إضافة الموظف.");
    if (r) onSaved(r.id);
  }
  async function archive() {
    if (await run(() => api(`/employees/${file!.id}`, { method: "PATCH", body: { archived: !file!.archivedAt } }), file!.archivedAt ? "رجع الموظف." : "اتأرشف الملف.")) onSaved();
  }

  // A file with money still on it: archiving hides that money from the lists, so ask first (same dialog, second step).
  if (file && confirming) return (
    <Dialog open onClose={onClose} title={`أرشفة ملف ${file.name}`}
      footer={<><Button onClick={() => setConfirming(false)}>رجوع</Button><Button variant="danger" disabled={busy} onClick={() => once(archive)}>أرشفة برضه</Button></>}>
      <p>{file.owedPt > 0 ? "عليه" : "ليه"} <Money pt={Math.abs(file.owedPt)} strong /> {file.owedPt > 0 ? "للمحل" : "عند المحل"}. الأرشفة هتخفيه من القوايم.</p>
      <p className="hint-line">ومش هتقدر تسجّل له سداد ولا أي حركة غير لما ترجّع الملف من الأرشيف.</p>
    </Dialog>
  );

  return (
    <Dialog open onClose={onClose} title={file ? `تعديل ملف ${file.name}` : "إضافة موظف"}
      footer={<>
        {file && <Button variant="danger" disabled={busy} onClick={() => (file.archivedAt || !file.owedPt ? once(archive) : setConfirming(true))} style={{ marginInlineEnd: "auto" }}>{file.archivedAt ? "إلغاء الأرشفة" : "أرشفة"}</Button>}
        <Button onClick={onClose}>رجوع</Button><Button variant="primary" type="submit" form={htmlId} disabled={busy || bad}>حفظ</Button>
      </>}>
      <form id={htmlId} onSubmit={submitWith(once, save)} className="form-grid" style={{ ["--cols" as string]: 2 }}>
        <Field label="الاسم" required><Input value={d.name} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label="الوظيفة"><Input list="jobs" value={d.job} onChange={(e) => set("job", e.target.value)} /></Field>
        <datalist id="jobs">{JOBS.map((j) => <option key={j} value={j} />)}</datalist>
        <Field label="الموبايل"><Input dir="ltr" inputMode="tel" value={d.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
        <Field label="تاريخ التعيين"><Input type="date" value={d.hireDate} onChange={(e) => set("hireDate", e.target.value)} /></Field>
        <Field label="المرتب الأساسي (شهري)"><Input num value={d.base} onChange={(e) => set("base", e.target.value)} /></Field>
        <Field label="ملاحظات"><Input value={d.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
        <div style={{ gridColumn: "1 / -1" }}><Switch checked={d.asTechnician} onChange={(v) => set("asTechnician", v)}>بيشتغل على العربيات (يظهر في الفنيين)</Switch></div>
        {file && <div style={{ gridColumn: "1 / -1" }}><Switch checked={d.active} onChange={(v) => set("active", v)}>{d.active ? "شغّال" : "موقوف (بيختفي من اختيار الفنيين على أوامر الشغل)"}</Switch></div>}
        {file && <p className="hint-line" style={{ gridColumn: "1 / -1" }}>تغيير المرتب الأساسي مش بيغيّر شهر اتقبض. التعديل بيتسجل في سجل العمليات.</p>}
      </form>
    </Dialog>
  );
}

export function StaffEmployees() {
  const f = useFmt();
  const [all, setAll] = useState(false);
  const q = useApi<Employee[]>(`/employees${all ? "?all=1" : ""}`);
  const [adding, setAdding] = useState(false);
  const rows = q.data ?? [];
  return (
    <div className="bo">
      <PageHead title="الموظفين" hint="ملف لكل واحد بيشتغل في المحل: المرتب الأساسي، اللي عليه، والمرتبات اللي اتقبضت."
        actions={<Button variant="primary" icon={<UserPlus />} onClick={() => setAdding(true)}>إضافة موظف</Button>} />
      {!q.data ? <PageState loading={q.loading} error={q.error} onRetry={q.reload} /> : (
        <Panel flush footer={<div className="row" style={{ justifyContent: "space-between" }}>
          <span className="hint-line">حسابات دخول المهندسين بتتدار من <Link to="/users">المستخدمين والصلاحيات</Link>. الملف هنا بس مربوط بيها.</span>
          <Switch checked={all} onChange={setAll}>عرض المؤرشفين</Switch>
        </div>}>
          {!rows.length ? <EmptyState icon={<UserPlus />} title="مفيش موظفين" body="اضغط «إضافة موظف» وابدأ بملف أول واحد." /> : <div className="table-wrap"><table className="table">
            <thead><tr><th>الاسم</th><th>الوظيفة</th><th>الموبايل</th><th>تاريخ التعيين</th><th className="num">المرتب الأساسي</th><th className="num">عليه</th></tr></thead>
            <tbody>{rows.map((e) => {
              const wa = e.phone ? whatsappLink(e.phone) : null;
              return (
                <tr key={e.id} className="is-clickable" tabIndex={0} onClick={() => go(`/staff/employee/${e.id}`)} onKeyDown={(ev) => ev.key === "Enter" && go(`/staff/employee/${e.id}`)}>
                  <td className="cell-main">{e.name}{e.technicianId && e.technicianActive && <> <Badge tone="neutral">فني</Badge></>}{!e.active && <> <Badge tone="outline">موقوف</Badge></>}{e.archivedAt && <> <Badge tone="outline">مؤرشف</Badge></>}</td>
                  {/* On a phone the job is a muted line under the name, not a labelled pair. */}
                  <td className={e.job ? "sub-sm" : "hide-sm"}>{e.job ?? NONE}</td>
                  {/* Empty phone, hire date and zero money hide on a phone card, so a person is name, phone and عليه. */}
                  <td className={e.phone ? undefined : "hide-sm"}>{e.phone ? (wa ? <a className="num" href={wa} target="_blank" rel="noreferrer" dir="ltr" onClick={(ev) => ev.stopPropagation()}>{e.phone}</a> : <span className="num" dir="ltr">{e.phone}</span>) : NONE}</td>
                  <td className={e.hireDate ? undefined : "hide-sm"}>{e.hireDate ? f.date(e.hireDate) : NONE}</td>
                  <td className={e.baseSalaryPt ? "num" : "num hide-sm"}>{e.baseSalaryPt ? <Money pt={e.baseSalaryPt} /> : NONE}</td>
                  <td className={e.owedPt ? "num" : "num hide-sm"}>{e.owedPt ? <Money pt={e.owedPt} strong /> : NONE}</td>
                </tr>
              );
            })}</tbody>
          </table></div>}
        </Panel>
      )}
      {adding && <EmployeeForm onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); if (id) go(`/staff/employee/${id}`); }} />}
    </div>
  );
}

export function EmployeeFile({ id }: { id: string }) {
  const f = useFmt();
  const q = useApi<Detail>(`/employees/${id}`);
  // One month's خصم, حافز and مصروف (the kinds the debt ledger leaves out; سلفة, مديونية and سداد are already there).
  // It opens on this month and follows a back-dated entry to its month, so every saved entry shows on the file.
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const m = useApi<{ entries: MonthEntry[] }>(`/staff?month=${month}`);
  const [editing, setEditing] = useState(false);
  const [entry, setEntry] = useState(false);
  const e = q.data;
  if (!e) return <div><PageHead title="ملف الموظف" back={{ to: "/staff", label: "الموظفين" }} /><PageState loading={q.loading} error={q.error} onRetry={q.reload} /></div>;
  const lastPaid = e.salaries.find((s) => !s.reversalOf && !s.reversed);
  const wa = e.phone ? whatsappLink(e.phone) : null;
  const moves = (m.data?.entries ?? []).filter((x) => x.employeeId === e.id && !["advance", "debt", "repayment"].includes(x.kind));
  const facts = [
    { label: "الموبايل", value: e.phone ? (wa ? <a className="num" href={wa} target="_blank" rel="noreferrer" dir="ltr">{e.phone}</a> : <span className="num" dir="ltr">{e.phone}</span>) : NONE },
    { label: "تاريخ التعيين", value: e.hireDate ? f.date(e.hireDate) : NONE },
    ...(e.notes ? [{ label: "ملاحظات", value: e.notes }] : []),
  ];
  return (
    <div className="bo">
      <PageHead title={e.name} back={{ to: "/staff", label: "الموظفين" }}
        sub={<span className="row" style={{ gap: 8 }}>
          {e.job && <span>{e.job}</span>}
          {!e.active && <Badge tone="outline">موقوف</Badge>}{e.archivedAt && <Badge tone="outline">مؤرشف</Badge>}
          {e.technicianId && e.technicianActive && <Badge tone="neutral">فني على أوامر الشغل</Badge>}
          {e.username && <Badge tone="neutral">حساب دخول: {e.username}</Badge>}
        </span>}
        actions={<>
          <Button icon={<Pencil />} onClick={() => setEditing(true)}>تعديل</Button>
          <Button variant="primary" icon={<HandCoins />} disabled={!!e.archivedAt} title={e.archivedAt ? "رجّع الملف من الأرشيف الأول" : undefined} onClick={() => setEntry(true)}>تسجيل حركة</Button>
        </>} />
      <div className="stack emp-file">
        <DL cols={facts.length} items={facts} />
        <div className="strip">
          <div className="strip__cell"><span className="strip__label">الأساسي</span><span className="strip__value"><Money pt={e.baseSalaryPt} /></span></div>
          <div className="strip__cell"><span className="strip__label">عليه دلوقتي</span><span className="strip__value"><Money pt={e.owedPt} /></span></div>
          <div className="strip__cell">
            <span className="strip__label">آخر مرتب اتقبض</span>
            {lastPaid ? <><span className="strip__value"><Money pt={lastPaid.netPt} /></span><span className="strip__note">شهر <span className="num">{f.s(monthOf(lastPaid.month))}</span></span></> : <span className="strip__value">{NONE}</span>}
          </div>
        </div>

        <Panel title="كشف حساب المديونية" hint="السلف والمديونيات بتزوّد اللي عليه، والسداد بيقلّله." flush>
          {!e.ledger.length ? <EmptyState icon={<NotebookTabs />} title="مفيش سلف ولا مديونيات" /> : (
            <div className="table-wrap"><table className="table table--compact table--ledger">
              <thead><tr><th>التاريخ</th><th>النوع</th><th>ملاحظة</th><th className="num">المبلغ</th><th className="num">الرصيد</th><th>مين وافق</th><th>اتدفعت إزاي</th><th>منين</th></tr></thead>
              <tbody>{e.ledger.map((l, i) => (
                <tr key={l.id}>
                  <td>{f.date(l.at)}</td><td>{LEDGER_KIND[l.kind]}</td><td className="note muted">{l.note && ltrMonths(l.note)}</td>
                  <td className="num"><span dir="ltr">{l.kind === "repayment" ? "−" : "+"}<Money pt={l.amountPt} cur={false} /></span></td>
                  <td className="num"><Money pt={l.balancePt} strong={i === e.ledger.length - 1} /></td>
                  {/* After the figures, so a phone card keeps date|type and amount|balance in the same slots. */}
                  {[approverOf(l), methodOf(l), sourceOf(l)].map((c, k) => <td key={k} className={shown(c)}>{c}</td>)}
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>

        <Panel title="حركات الشهر" sub={<>الخصومات والحوافز والمصروفات في شهر <span className="num">{f.s(monthOf(month))}</span>. السلف والسداد في كشف المديونية.</>} flush>
          {!m.data ? <PageState loading={m.loading} error={m.error} onRetry={m.reload} /> : !moves.length ? <EmptyState icon={<ReceiptText />} title="مفيش خصومات ولا حوافز الشهر ده" /> : (
            <div className="table-wrap"><table className="table table--compact table--ledger">
              <thead><tr><th>التاريخ</th><th>النوع</th><th>ملاحظة</th><th className="num">المبلغ</th><th>مين وافق</th><th>اتدفعت إزاي</th><th>منين</th></tr></thead>
              <tbody>{moves.map((x) => (
                <tr key={x.id}>
                  <td>{f.date(x.at)}</td><td>{KIND[x.kind]}</td><td className="note muted">{x.note && ltrMonths(x.note)}</td>
                  <td className="num"><Money pt={x.amountPt} /></td>
                  {[approverOf(x), methodOf(x), sourceOf(x)].map((c, k) => <td key={k} className={shown(c)}>{c}</td>)}
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>

        <Panel title="المرتبات" flush>
          {!e.salaries.length ? <EmptyState icon={<Banknote />} title="لسه مفيش مرتب اتقبض" /> : (
            <div className="table-wrap"><table className="table table--compact">
              <thead><tr><th>الشهر</th><th className="num">الصافي</th><th>تاريخ القبض</th><th>من الخزنة</th><th>الحالة</th></tr></thead>
              <tbody>{e.salaries.filter((s) => !s.reversalOf).map((s) => (
                <tr key={s.id}>
                  <td><span className="num">{f.s(monthOf(s.month))}</span></td><td className="num"><Money pt={s.netPt} /></td><td>{f.date(s.paidAt)}</td><td>{s.fromCash ? "نعم" : "لا"}</td>
                  <td>{s.reversed ? <Badge tone="bad" dot>اتلغى</Badge> : <Badge tone="ok" dot>اتقبض</Badge>}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
      </div>
      {editing && <EmployeeForm file={e} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); q.reload(); }} />}
      {entry && <EntryDialog people={[{ employeeId: e.id, name: e.name, role: e.job ?? "", active: e.active }]} who={e.id} onClose={() => setEntry(false)} onSaved={(at) => { setEntry(false); q.reload(); if (at.slice(0, 7) === month) m.reload(); else setMonth(at.slice(0, 7)); }} />}
    </div>
  );
}
