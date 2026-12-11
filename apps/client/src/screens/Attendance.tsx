/**
 * الحضور والانصراف: manual check-in and check-out per employee until the fingerprint machine is installed.
 * - Day: one row per active employee; «حضور دلوقتي» / «انصراف دلوقتي» stamp the time, any time can be typed (Cairo clock). Each change saves at once (PUT is absolute).
 * - Month: days present, late days and hours per employee; a click opens that person's days.
 */
import { Fragment, useState } from "react";
import { ChevronLeft, ChevronRight, Eraser, LogIn, LogOut, UsersRound } from "lucide-react";
import { Badge, Button, EmptyState, IconButton, Input, Panel, Segmented, useFmt } from "@jc/ui";
import { cairoDay } from "@jc/core";
import { PageHead, PageState } from "../shell/Shell";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";

type Row = { id: string; checkIn: string | null; checkOut: string | null; note: string | null };
type Person = { id: string; name: string; job: string | null; row: Row | null };
type DayData = { day: string; startTime: string; employees: Person[] };
type MonthPerson = { id: string; name: string; job: string | null; daysPresent: number; lateDays: number; totalMinutes: number; days: { day: string; checkIn: string | null; checkOut: string | null }[] };
type MonthData = { month: string; startTime: string; employees: MonthPerson[] };

/** The shop's clock: an ISO instant → "HH:MM" in Cairo. */
const cairoHm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** A Cairo day and "HH:MM" → the ISO instant (the offset moves with Egypt's summer time, so it is found from the clock itself). */
function cairoToIso(day: string, hm: string) {
  const want = Date.parse(`${day}T${hm}:00Z`);
  let t = want;
  for (let i = 0; i < 3; i++) t -= Date.parse(new Date(t).toLocaleString("sv-SE", { timeZone: "Africa/Cairo" }).replace(" ", "T") + "Z") - want;
  return new Date(t).toISOString();
}
const minutes = (a: string | null, b: string | null) => (a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000)) : null);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const addMonths = (m: string, n: number) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const late = (iso: string, start: string) => cairoHm(iso) > start;

function useHours() {
  const f = useFmt();
  return (min: number | null) => (min == null ? "" : f.s(`${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`));
}

/** A time typed by hand: saved when the field loses focus or Enter is pressed, and only when it changed. */
function TimeField({ value, label, onCommit, wide }: { value: string; label: string; onCommit: (hm: string) => void; wide?: boolean }) {
  const [v, setV] = useState(value);
  const commit = () => { if (v !== value) onCommit(v); };
  return <Input type="time" className="att-time" value={v} aria-label={label} style={wide ? undefined : { width: 150 }}
    onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />;
}

export function StaffAttendance() {
  const [view, setView] = useState<"day" | "month">("day");
  return (
    <div className="stack bo">
      <PageHead title="الحضور والانصراف" hint="تسجيل يدوي لحد ما جهاز البصمة يتركب"
        actions={<Segmented label="العرض" value={view} onChange={setView} options={[{ value: "day", label: "اليوم" }, { value: "month", label: "الشهر" }]} />} />
      {view === "day" ? <DayView /> : <MonthView />}
    </div>
  );
}

function DayView() {
  const f = useFmt();
  const hours = useHours();
  const run = useAction();
  const today = cairoDay();
  const [day, setDay] = useState(today);
  const d = useApi<DayData>(`/attendance?day=${day}`);
  const isToday = day === today;
  const people = d.data?.employees ?? [];
  const start = d.data?.startTime ?? "09:00";

  const save = (p: Person, v: { checkIn?: string | null; checkOut?: string | null; note?: string | null }, ok?: string) => run(() => api("/attendance", {
    method: "PUT", body: { employeeId: p.id, day, checkIn: p.row?.checkIn ?? null, checkOut: p.row?.checkOut ?? null, note: p.row?.note ?? null, ...v },
  }), ok);
  const at = (p: Person, key: "checkIn" | "checkOut", hm: string) => save(p, { [key]: hm ? cairoToIso(day, hm) : null });
  const now = (p: Person, key: "checkIn" | "checkOut") => save(p, { [key]: new Date().toISOString() }, key === "checkIn" ? "اتسجّل الحضور" : "اتسجّل الانصراف");

  const status = (p: Person) => {
    const r = p.row;
    if (!r?.checkIn) return isToday ? "wait" : "absent";
    return late(r.checkIn, start) ? "late" : "ok";
  };
  const count = (s: string) => people.filter((p) => status(p) === s).length;

  return (
    <>
      <div className="att-bar">
        <div className="row" style={{ gap: 4 }}>
          <IconButton label="اليوم اللي فات" onClick={() => setDay(addDays(day, -1))}><ChevronRight /></IconButton>
          <Input type="date" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value > today ? today : e.target.value)} aria-label="اليوم" style={{ width: 170 }} />
          <IconButton label="اليوم اللي بعده" disabled={isToday} onClick={() => setDay(addDays(day, 1))}><ChevronLeft /></IconButton>
          {!isToday && <Button variant="ghost" onClick={() => setDay(today)}>النهارده</Button>}
        </div>
        {d.data && <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <Badge tone="ok">حاضر <span className="num">{f.s(count("ok"))}</span></Badge>
          <Badge tone="warn">متأخر <span className="num">{f.s(count("late"))}</span></Badge>
          <Badge tone={isToday ? "neutral" : "bad"}>{isToday ? "لسه" : "غايب"} <span className="num">{f.s(count(isToday ? "wait" : "absent"))}</span></Badge>
        </div>}
      </div>
      {!d.data ? <PageState loading={d.loading} error={d.error} onRetry={d.reload} /> : (
        <Panel flush>
          {!people.length ? <EmptyState icon={<UsersRound />} title="مفيش موظفين" body="ضيف ملف لكل موظف من صفحة الموظفين وهيظهر هنا." /> : (
            <div className="table-wrap"><table className="table att-table">
              <thead><tr><th>الموظف</th><th>الحضور</th><th>الانصراف</th><th>الساعات</th><th>الحالة</th><th>ملاحظة</th></tr></thead>
              <tbody>{people.map((p) => {
                const r = p.row, s = status(p);
                return (
                  <tr key={`${day}-${p.id}`}>
                    <td className="cell-main">{p.name}{p.job && <span className="muted"> · {p.job}</span>}</td>
                    <td>{r?.checkIn
                      ? <TimeField key={r.checkIn} value={cairoHm(r.checkIn)} label={`حضور ${p.name}`} onCommit={(hm) => at(p, "checkIn", hm)} />
                      : <div className="att-act">
                        {isToday && <Button icon={<LogIn />} onClick={() => now(p, "checkIn")}>حضور دلوقتي</Button>}
                        <TimeField key={`n${r?.id}`} value="" label={`وقت حضور ${p.name}`} onCommit={(hm) => hm && at(p, "checkIn", hm)} />
                      </div>}</td>
                    <td>{r?.checkOut
                      ? <TimeField key={r.checkOut} value={cairoHm(r.checkOut)} label={`انصراف ${p.name}`} onCommit={(hm) => at(p, "checkOut", hm)} />
                      : r?.checkIn && <div className="att-act">
                        {isToday && <Button variant="secondary" size="lg" icon={<LogOut />} onClick={() => now(p, "checkOut")}>انصراف دلوقتي</Button>}
                        <TimeField key={`o${r.id}`} value="" label={`وقت انصراف ${p.name}`} onCommit={(hm) => hm && at(p, "checkOut", hm)} />
                      </div>}</td>
                    <td className={r?.checkOut ? "num" : "num hide-sm"}>{r ? hours(minutes(r.checkIn, r.checkOut)) : ""}</td>
                    <td>{s === "ok" ? <Badge tone="ok">حاضر</Badge> : s === "late" ? <Badge tone="warn">متأخر</Badge> : s === "wait" ? <Badge>لسه</Badge> : <Badge tone="bad">غايب</Badge>}</td>
                    <td><div className="att-note">
                      <Input key={`${r?.note}`} defaultValue={r?.note ?? ""} aria-label={`ملاحظة ${p.name}`} placeholder="ملاحظة"
                        onBlur={(e) => { const v = e.target.value.trim(); if (v !== (r?.note ?? "")) save(p, { note: v || null }); }} />
                      {r && <IconButton label={`مسح ${p.name}`} title="مسح" onClick={() => save(p, { checkIn: null, checkOut: null, note: null }, "اتمسح")}><Eraser /></IconButton>}
                    </div></td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
        </Panel>
      )}
    </>
  );
}

function MonthView() {
  const f = useFmt();
  const hours = useHours();
  const thisMonth = cairoDay().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [open, setOpen] = useState<string | null>(null);
  const m = useApi<MonthData>(`/attendance/month?month=${month}`);
  const people = m.data?.employees ?? [];
  const start = m.data?.startTime ?? "09:00";

  return (
    <>
      <div className="att-bar">
        <div className="row" style={{ gap: 4 }}>
          <IconButton label="الشهر اللي فات" onClick={() => setMonth(addMonths(month, -1))}><ChevronRight /></IconButton>
          <Input type="month" value={month} max={thisMonth} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="الشهر" style={{ width: 170 }} />
          <IconButton label="الشهر اللي بعده" disabled={month >= thisMonth} onClick={() => setMonth(addMonths(month, 1))}><ChevronLeft /></IconButton>
        </div>
      </div>
      {!m.data ? <PageState loading={m.loading} error={m.error} onRetry={m.reload} /> : (
        <Panel flush>
          {!people.length ? <EmptyState icon={<UsersRound />} title="مفيش موظفين" body="ضيف ملف لكل موظف من صفحة الموظفين وهيظهر هنا." /> : (
            <div className="table-wrap"><table className="table att-table">
              <thead><tr><th>الموظف</th><th className="num">أيام الحضور</th><th className="num">أيام التأخير</th><th className="num">إجمالي الساعات</th></tr></thead>
              <tbody>{people.map((p) => (
                <Fragment key={p.id}>
                  <tr className="att-pick" onClick={() => setOpen(open === p.id ? null : p.id)} aria-expanded={open === p.id}>
                    <td className="cell-main">{p.name}{p.job && <span className="muted"> · {p.job}</span>}</td>
                    <td className="num">{f.s(p.daysPresent)}</td>
                    <td className="num">{f.s(p.lateDays)}</td>
                    <td className="num">{hours(p.totalMinutes)}</td>
                  </tr>
                  {open === p.id && <tr className="att-days"><td colSpan={4}>
                    {!p.days.length ? <span className="muted">مفيش حضور مسجّل في الشهر ده.</span> : <ul>{p.days.map((x) => (
                      <li key={x.day}>
                        <span className="num">{f.s(x.day.slice(8))}</span>
                        <span className="num">{x.checkIn ? f.time(x.checkIn) : "—"}</span>
                        <span className="num">{x.checkOut ? f.time(x.checkOut) : "—"}</span>
                        <span className="num">{hours(minutes(x.checkIn, x.checkOut))}</span>
                        {x.checkIn && late(x.checkIn, start) && <Badge tone="warn">متأخر</Badge>}
                      </li>
                    ))}</ul>}
                  </td></tr>}
                </Fragment>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
      )}
    </>
  );
}
