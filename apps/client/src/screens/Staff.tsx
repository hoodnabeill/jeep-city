/**
 * الموظفين: everything about the engineers and technicians in one section, apart from the general reports.
 * - Performance: the people report (cars, comebacks, labor, parts, bonuses) for any period.
 * - Money: advances, debts, repayments, expenses spent on them, bonuses, and what each one owes the shop.
 * - Attendance: waits for the network fingerprint clock.
 * - Employees, the file and the salary sheet: Employees.tsx and Salaries.tsx.
 */
import { useState } from "react";
import { Fingerprint, HandCoins, ReceiptText, UsersRound } from "lucide-react";
import { Badge, Button, EmptyState, Input, Money, Panel, useFmt } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { useApi } from "../data/hooks";
import { Link } from "../lib";
import { Reports } from "./Reports";
import { approverOf, EntryDialog, KIND, ltrMonths, methodOf, NONE, shown, sourceOf, today, type Kind } from "./StaffEntry";

type Person = { employeeId: string; userId: string | null; technicianId: string | null; name: string; role: string; active: boolean; owedPt: number; advancePt: number; debtPt: number; repaymentPt: number; expensePt: number; deductionPt: number; bonusPt: number };
type Entry = { id: string; kind: Kind; person: string; employeeId: string; amountPt: number; at: string; fromCash: boolean; note: string | null; approvedByName: string | null; paymentMethodId: string | null; paymentMethodLabel: string | null };
type StaffData = { month: string; people: Person[]; entries: Entry[] };

const thisMonth = () => today().slice(0, 7);
/** A month figure of 0 hides on a phone card, so a person is name, the month's movements and عليه. */
const zero = (pt: number) => (pt ? "num" : "num hide-sm");
/** A month figure: 0 is a dash on desktop too (like /staff), so the one row with money stands out. */
const fig = (pt: number) => (pt ? <Money pt={pt} /> : NONE);

export function StaffPerformance() {
  return <Reports fixed="people" />;
}

export function StaffMoney() {
  const f = useFmt();
  const [month, setMonth] = useState(thisMonth());
  const s = useApi<StaffData>(`/staff?month=${month}`);
  const [d, setD] = useState<{ who?: string } | null>(null);
  const people = s.data?.people ?? [];

  return (
    <div className="bo">
      <PageHead title="السلف والمصروفات والمديونيات" sub="اللي على كل موظف للمحل، وحركات الشهر: سلف ومديونيات وسداد ومصروفات وخصومات وحوافز."
        actions={<>
          <Input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="الشهر" style={{ width: 170 }} />
          <Button variant="primary" icon={<HandCoins />} disabled={!people.length} onClick={() => setD({})}>تسجيل حركة</Button>
        </>} />
      {!s.data ? <PageState loading={s.loading} error={s.error} onRetry={s.reload} /> : <div className="stack">
        <Panel title="الموظفين" sub="«عليه» = السلف والمديونيات من الأول ناقص اللي سدّده." flush>
          {!people.length ? <EmptyState icon={<UsersRound />} title="مفيش موظفين" body={<>ضيف ملف لكل موظف من <Link to="/staff">الموظفين</Link>، وبعدها سجّل حركاته من هنا.</>} /> : <div className="table-wrap"><table className="table">
            <thead><tr><th>الاسم</th><th>الصفة</th><th className="num">سلف الشهر</th><th className="num">مديونيات الشهر</th><th className="num">سداد الشهر</th><th className="num">مصروفات الشهر</th><th className="num">خصومات الشهر</th><th className="num">حوافز الشهر</th><th className="num">عليه</th><th /></tr></thead>
            <tbody>{people.map((p) => (
              <tr key={p.employeeId}>
                <td className="cell-main"><Link to={`/staff/employee/${p.employeeId}`}>{p.name}</Link>{!p.active && <> <Badge tone="outline">موقوف</Badge></>}</td>
                <td>{p.role}</td>
                <td className={zero(p.advancePt)}>{fig(p.advancePt)}</td>
                <td className={zero(p.debtPt)}>{fig(p.debtPt)}</td>
                <td className={zero(p.repaymentPt)}>{fig(p.repaymentPt)}</td>
                <td className={zero(p.expensePt)}>{fig(p.expensePt)}</td>
                <td className={zero(p.deductionPt)}>{fig(p.deductionPt)}</td>
                <td className={zero(p.bonusPt)}>{fig(p.bonusPt)}</td>
                <td className="num"><Money pt={p.owedPt} strong /></td>
                <td><Button size="sm" variant="ghost" aria-label={`تسجيل حركة لـ ${p.name}`} onClick={() => setD({ who: p.employeeId })}>حركة</Button></td>
              </tr>
            ))}</tbody>
          </table></div>}
        </Panel>
        <Panel title={<>حركات <span className="num">{f.s(month.replace("-", "/"))}</span></>} flush>
          {!s.data.entries.length ? <EmptyState icon={<ReceiptText />} title="مفيش حركات في الشهر ده" body="السلف والمديونيات والسداد والمصروفات والخصومات والحوافز بتظهر هنا أول ما تتسجل." /> : (
            <div className="table-wrap"><table className="table table--compact">
              <thead><tr><th>التاريخ</th><th>الموظف</th><th>النوع</th><th>مين وافق</th><th>اتدفعت إزاي</th><th>منين</th><th>ملاحظة</th><th className="num">المبلغ</th></tr></thead>
              <tbody>{s.data.entries.map((e) => {
                const cells = [approverOf(e), methodOf(e), sourceOf(e)];
                return (
                  <tr key={e.id}><td>{f.date(e.at)}</td><td className="cell-main">{e.person}</td><td>{KIND[e.kind]}</td>{cells.map((c, i) => <td key={i} className={shown(c)}>{c}</td>)}<td className="muted">{e.note && ltrMonths(e.note)}</td><td className="num"><Money pt={e.amountPt} /></td></tr>
                );
              })}</tbody>
            </table></div>
          )}
        </Panel>
      </div>}
      {d && <EntryDialog people={people} who={d.who} onClose={() => setD(null)} onSaved={() => { setD(null); s.reload(); }} />}
    </div>
  );
}

export function StaffAttendance() {
  return (
    <div className="bo">
      <PageHead title="الحضور والانصراف" sub="حضور وانصراف المهندسين والفنيين من جهاز البصمة." />
      <EmptyState icon={<Fingerprint />} title="مستني جهاز البصمة"
        body="أول ما جهاز البصمة يتركّب على شبكة المحل، الحضور والانصراف هيتسجلوا هنا لوحدهم: مين جه، مين اتأخر، مين غاب، والساعات الإضافية لكل موظف." />
    </div>
  );
}
