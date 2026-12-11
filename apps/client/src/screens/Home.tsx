import { ArrowLeft, Plus, Search } from "lucide-react";
import { useFmt } from "@jc/ui";
import { daysIn, Link, useCan, useSession } from "../lib";
import { useApi, useLongStayDays } from "../data/hooks";
import type { WorkOrderRow } from "../data/types";
import { visibleNav, visibleSections } from "../shell/sections";
import { CarRow } from "./common";

/** One count of the «النهارده» strip: a grey bar while it loads, «—» if its request failed, «مفيش» at 0. */
function Today({ to, label, n, loading, error, sub, warn }: { to: string; label: string; n: number; loading: boolean; error: boolean; sub?: string; warn?: boolean }) {
  const f = useFmt();
  const ready = !loading && !error;
  return (
    <Link to={to} className="today__cell">
      <span className="today__label">{label}</span>
      {loading ? <span className="skeleton__bar today__bar" aria-label="جاري التحميل" /> : error ? <span className="today__n today__n--none" aria-label="تعذر التحميل">—</span>
        : n === 0 ? <span className="today__n today__n--none">مفيش</span> : <span className={`today__n${warn ? " is-warn" : ""}`}>{f.n(n)}</span>}
      <span className="today__sub">{ready ? sub : ""}</span>
    </Link>
  );
}

/** The start page: what needs attention today, then one tile per section the user may open. */
export function Home() {
  const { user } = useSession();
  const f = useFmt();
  const seeStock = useCan("item.view"), seeDebts = useCan("customer.viewBalance"), canIntake = useCan("workOrder.create");
  const inShop = useApi<WorkOrderRow[]>("/work-orders?status=in_shop");
  const feed = useApi<{ reminders: unknown[]; debts: unknown[] }>("/alerts");
  const low = useApi<unknown[]>(seeStock ? "/items/low-stock" : null);
  const longDays = useLongStayDays();
  const late = (inShop.data ?? []).filter((w) => daysIn(w.enteredAt) >= longDays).length;
  const st = (r: { data?: unknown; error?: unknown; loading: boolean }) => ({ loading: r.loading && !r.data, error: !!r.error && !r.data });
  const cells = [
    <Today key="shop" to="/reception" label="في الورشة" n={inShop.data?.length ?? 0} {...st(inShop)} sub={late ? `منهم ${f.n(late)} متأخرة` : inShop.data?.length ? "ولا واحدة متأخرة" : ""} warn={late > 0} />,
    <Today key="due" to="/alerts" label="تذكيرات حان موعدها" n={feed.data?.reminders.length ?? 0} {...st(feed)} warn />,
    seeStock && <Today key="low" to="/items?low=1" label="أصناف تحت الحد الأدنى" n={low.data?.length ?? 0} {...st(low)} warn />,
    seeDebts && <Today key="debt" to="/customers?debt=1" label="مديونيات متأخرة" n={feed.data?.debts.length ?? 0} {...st(feed)} warn />,
  ].filter(Boolean);
  // Phone: the cars in the shop as short rows; an engineer sees the cars he received first.
  const all = inShop.data ?? [];
  const mine = all.filter((w) => w.engineerId === user?.id);
  const rows = user?.role === "engineer" && mine.length ? mine : all;
  return (
    <div className="home">
      <h1 className="home__hello">أهلًا {user?.name.split(" ")[0]}</h1>
      <div className="home__start phone-only">
        <button type="button" className="home__search" onClick={() => dispatchEvent(new Event("jc:search"))}><Search aria-hidden /><span>رقم اللوحة، اسم العميل أو الموبايل</span></button>
        {canIntake && <Link to="/intake" className="btn btn--primary btn--lg home__intake"><Plus aria-hidden />استقبال سيارة</Link>}
      </div>
      <section className="today" aria-labelledby="today-h" style={{ ["--n" as string]: cells.length }}>
        <h2 className="today__title" id="today-h">النهارده</h2>
        <div className="today__grid">{cells}</div>
      </section>
      {all.length > 0 && (
        <section className="home__cars phone-only" aria-labelledby="cars-h">
          <div className="home__cars-head">
            <h2 id="cars-h">{rows === mine && mine.length ? "عربياتك في الورشة" : "في الورشة"}</h2>
            <Link to="/reception">الكل ({f.n(all.length)})</Link>
          </div>
          <div className="car-rows">{rows.slice(0, 6).map((w) => <CarRow key={w.id} wo={w} longDays={longDays} />)}</div>
        </section>
      )}
      <div className="home__tiles">
        {visibleSections(user).map((s) => {
          const nav = visibleNav(s, user);
          return (
            <Link key={s.id} to={nav[0].to} className="home-tile">
              <span className="home-tile__icon"><s.icon aria-hidden /></span>
              <span className="home-tile__title">{s.label}</span>
              <span className="home-tile__sub">{s.sub}</span>
              <span className="home-tile__go"><ArrowLeft aria-hidden /></span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
