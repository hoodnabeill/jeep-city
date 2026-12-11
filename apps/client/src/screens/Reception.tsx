import { useState } from "react";
import { AlarmClock, CalendarClock, CalendarPlus, Phone, Plus, ReceiptText, Search, SearchX } from "lucide-react";
import type { ReactNode } from "react";
import { Avatar, Badge, Button, EmptyState, Input, Segmented, Select, useFmt, When } from "@jc/ui";
import { PageHead, PageState } from "../shell/Shell";
import { daysIn, go, since, useCan, useRemembered } from "../lib";
import { qs, useApi, useLongStayDays } from "../data/hooks";
import type { User, WOStatus, WorkOrderRow } from "../data/types";
import { carName, CarPlate, CarRow, StatusBadge, WO_TYPE } from "./common";

type Tone = "ok" | "warn" | "bad" | "neutral";
type Step = { tone: Tone; icon: ReactNode; text: string; action?: { label: string; icon: ReactNode; to: string; primary?: boolean } };

/** What the advisor does next for an order, from the list fields only (the list carries no totals, phone or parts state). */
function nextStep(w: WorkOrderRow, canBill: boolean, date: (iso: string) => string, now = Date.now()): Step | null {
  const call = { label: "كلّم العميل", icon: <Phone />, to: `/customers/${w.customer.id}` };
  if (w.status === "ready") return w.type === "repair"
    ? { tone: "ok", icon: <ReceiptText />, text: "جاهز: اعمل البيان وسلّم", action: canBill ? { label: "تسليم", icon: <ReceiptText />, to: `/statements/new?wo=${w.id}`, primary: true } : call }
    : { tone: "ok", icon: <ReceiptText />, text: "جاهز: اقفل الأمر", action: { label: "اقفل الأمر", icon: <ReceiptText />, to: `/work-orders/${w.id}`, primary: true } };
  if (w.status !== "open") return null;
  if (w.type !== "repair") return { tone: "neutral", icon: <CalendarClock />, text: `${WO_TYPE[w.type]}: يتقفل من الأمر` };
  if (!w.expectedAt) return { tone: "warn", icon: <CalendarPlus />, text: "مفيش موعد تسليم", action: { label: "حدد موعد", icon: <CalendarPlus />, to: `/work-orders/${w.id}` } };
  const due = Date.parse(w.expectedAt);
  if (due < now) return { tone: "bad", icon: <AlarmClock />, text: `فات الموعد ${since(w.expectedAt, now)}`, action: call };
  if (new Date(due).toDateString() === new Date(now).toDateString()) return { tone: "warn", icon: <AlarmClock />, text: "التسليم النهارده", action: call };
  return { tone: "neutral", icon: <CalendarClock />, text: `التسليم ${date(w.expectedAt)}` };
}

/** Days in the shop against the promised days (enteredAt to expectedAt): the list's honest stand-in for a labour-hours ring. */
function dueBar(w: WorkOrderRow, now = Date.now()) {
  if (!w.expectedAt) return null;
  const day = 864e5, start = Date.parse(w.enteredAt);
  const total = Math.max(1, Math.ceil((Date.parse(w.expectedAt) - start) / day));
  const used = Math.max(0, Math.floor((now - start) / day));
  return { used, total, tone: Date.parse(w.expectedAt) < now ? "bad" : used >= total - 1 ? "warn" : "ok" };
}

export function Reception() {
  const f = useFmt();
  const canBill = useCan("statement.create");
  const longDays = useLongStayDays();
  const [status, setStatus] = useRemembered<"in_shop" | "all" | WOStatus>("reception.status", "in_shop");
  const [eng, setEng] = useRemembered("reception.engineer", "");
  const [q, setQ] = useState("");
  const users = useApi<User[]>("/users");
  const filters = { engineerId: eng, q: q.trim().length >= 2 ? q.trim() : undefined };
  const list = useApi<WorkOrderRow[]>(`/work-orders?${qs({ status: status === "all" ? undefined : status, ...filters })}`);
  // Counts on the status tabs come from the in-shop list with the same filters; delivered/all are unbounded, so they get no count.
  const shop = useApi<WorkOrderRow[]>(status === "in_shop" ? null : `/work-orders?${qs({ status: "in_shop", ...filters })}`);
  const shopRows = (status === "in_shop" ? list.data : shop.data) ?? [];
  const count = (st?: WOStatus) => <span className="rcp-count">{f.n(st ? shopRows.filter((w) => w.status === st).length : shopRows.length)}</span>;
  const late = shopRows.filter((w) => daysIn(w.enteredAt) >= longDays).length;
  const rows = list.data ?? [];
  const [shown, setShown] = useState(30); // phone list: 30 rows at a time
  const statusLabel = (st: string) => ({ in_shop: "في الورشة", open: "جاري الشغل", ready: "جاهز للتسليم", delivered: "تم التسليم", all: "الكل" } as Record<string, string>)[st];
  const shopCount = (st?: WOStatus) => f.n(st ? shopRows.filter((w) => w.status === st).length : shopRows.length);
  return (
    <div className="rcp">
      <PageHead title="الاستقبال وأوامر الشغل"
        sub={<>{f.n(rows.length)} أمر في هذه القائمة{late > 0 && <> · <span className="rcp-late">{f.n(late)} متأخرة ({f.n(longDays)} أيام أو أكتر)</span></>}</>}
        actions={<Button variant="primary" icon={<Plus />} onClick={() => go("/intake")}>استقبال سيارة</Button>} />
      <div className="toolbar">
        <div className="input-group grow">
          <Search />
          <Input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && rows.length === 1) go(`/work-orders/${rows[0].id}`); }} placeholder="رقم الأمر، اللوحة، الشاسيه أو العميل" aria-label="بحث في أوامر الشغل" />
        </div>
        {/* Phone: the two filters side by side; each opens the phone's own picker */}
        <div className="rcp-filters phone-only">
          <Select value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setShown(30); }} aria-label="الحالة">
            <option value="in_shop">{statusLabel("in_shop")} ({shopCount()})</option>
            <option value="open">{statusLabel("open")} ({shopCount("open")})</option>
            <option value="ready">{statusLabel("ready")} ({shopCount("ready")})</option>
            <option value="delivered">{statusLabel("delivered")}</option>
            <option value="all">{statusLabel("all")}</option>
          </Select>
          <Select value={eng} onChange={(e) => { setEng(e.target.value); setShown(30); }} aria-label="المهندس">
            <option value="">كل المهندسين</option>
            {(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
          </Select>
        </div>
        <span className="rcp-desk-filters"><Segmented label="الحالة" value={status} onChange={setStatus} options={[
          { value: "in_shop", label: <>في الورشة {count()}</> }, { value: "open", label: <>جاري الشغل {count("open")}</> }, { value: "ready", label: <>جاهز للتسليم {count("ready")}</> }, { value: "delivered", label: "تم التسليم" }, { value: "all", label: "الكل" },
        ]} />
        <Select value={eng} onChange={(e) => setEng(e.target.value)} aria-label="المهندس" style={{ width: 200 }}>
          <option value="">كل المهندسين</option>
          {(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
        </Select></span>
      </div>
      <PageState loading={list.loading && !list.data} error={list.error} onRetry={list.reload} />
      {rows.length > 0 && (
        <div className="rcp-phone phone-only">
          <div className="car-rows">
            {rows.slice(0, shown).map((w) => {
              const step = nextStep(w, canBill, f.date);
              return <CarRow key={w.id} wo={w} longDays={longDays} flag={step && (step.tone === "bad" || step.text === "التسليم النهارده") ? { text: step.text, tone: step.tone } : undefined} />; // late or due today; a missing date is the job page's business
            })}
          </div>
          {rows.length > shown && <Button block onClick={() => setShown(shown + 30)}>عرض المزيد ({f.n(rows.length - shown)})</Button>}
        </div>
      )}
      <div className="panel rcp-panel">
        <div className="table-wrap hide-sm">
          <table className="table rcp-table">
            <thead>
              <tr><th>رقم الأمر</th><th>الحالة والخطوة الجاية</th><th>السيارة واللوحة</th><th>العميل والملاحظات</th><th>مهندس الاستقبال</th><th>في الورشة من</th><th><span className="sr-only">الإجراء</span></th></tr>
            </thead>
            <tbody>
              {rows.map((w) => {
                const active = w.status === "open" || w.status === "ready";
                const days = daysIn(w.enteredAt);
                const step = nextStep(w, canBill, f.date);
                // Age turns amber at the long-stay setting and red at twice it; when the flag already says late, it stays quiet so each row has one alarm.
                const age = !active || step?.tone === "bad" ? "ok" : days >= longDays * 2 ? "bad" : days >= longDays ? "warn" : "ok";
                const bar = active ? dueBar(w) : null;
                const note = w.engineerNotes ?? w.complaint;
                return (
                  <tr key={w.id} className={`is-clickable rcp-row rcp-row--${step?.tone ?? "neutral"}`} onClick={() => go(`/work-orders/${w.id}`)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go(`/work-orders/${w.id}`)}>
                    <td><span className="rcp-no num">{f.s(w.number)}</span>{w.type !== "repair" && <Badge tone="outline">{WO_TYPE[w.type]}</Badge>}</td>
                    <td>{step && <span className={`rcp-flag rcp-flag--${step.tone}`}>{step.icon}{step.text}</span>}<span className="rcp-status"><StatusBadge status={w.status} /></span></td>
                    <td><div className="rcp-car"><CarPlate v={w.vehicle} /><span><span className="cell-main lat">{carName(w.vehicle)}</span><span className="cell-sub lat">{w.vehicle?.chassis}</span></span></div></td>
                    <td><span className="cell-main">{w.customer.name}</span>{note && <span className="cell-sub rcp-note" title={note}>{note}</span>}</td>
                    <td>{w.engineer && <span className="rcp-eng"><Avatar name={w.engineer} />{w.engineer}</span>}</td>
                    <td>
                      {active && <span className={`rcp-age rcp-age--${age}`}>{since(w.enteredAt)}</span>}
                      {bar && <span className={`rcp-bar rcp-bar--${bar.tone}`} title="أيام في الورشة من الأيام المتفق عليها">
                        <span className="rcp-bar__track"><span style={{ width: `${Math.min(100, (bar.used / bar.total) * 100)}%` }} /></span>
                        <span className="num">{f.n(bar.used)}/{f.n(bar.total)}</span> يوم
                      </span>}
                      <span className="cell-sub"><When iso={w.enteredAt} /></span>
                    </td>
                    <td className="rcp-act">{step?.action && <Button size="sm" variant={step.action.primary ? "primary" : "secondary"} icon={step.action.icon}
                      onClick={(e) => { e.stopPropagation(); go(step.action!.to); }} onKeyDown={(e) => e.stopPropagation()}>{step.action.label}</Button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {list.data && rows.length === 0 && <EmptyState icon={<SearchX />} title="لا توجد أوامر بهذا البحث" body="غيّر الفلتر أو امسح كلمة البحث." action={<Button onClick={() => { setQ(""); setStatus("all"); setEng(""); }}>مسح الفلاتر</Button>} />}
      </div>
    </div>
  );
}
