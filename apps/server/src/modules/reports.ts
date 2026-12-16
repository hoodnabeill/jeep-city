/**
 * General report (التقرير العام), Admin only (report.view). Every report has the same shape so the client can show,
 * print and export any of them: { title, columns, rows, totals?, summary? }. Money is in piasters, quantities in thousandths.
 * Dates are shop days in Cairo; a statement's day is its statement_date.
 */
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { cairoDay, can, deniedMessage, owedAfterPt, type Action } from "@jc/core";
import { actorOf, requirePerm } from "../auth/auth";
import type { Db } from "../db/client";
import { cairoDate, lineValueSql, rows } from "../db/sqlutil";
import { AppError } from "../errors";
import { payrollSheet } from "./staff";
import { lowStockWhere } from "./items";
import { items, itemVariants, stockLevels } from "../db/schema";

export type Col = { key: string; label: string; type: "text" | "date" | "int" | "money" | "qty" };
export type Report = { title: string; columns: Col[]; rows: Record<string, unknown>[]; totals?: Record<string, number>; summary?: Record<string, number>; note?: string };

const Q = z.object({ from: z.iso.date(), to: z.iso.date() });
const day = cairoDate;
/** Postgres sends bigint sums as strings. Only columns declared money, qty or int become numbers; text such as phones and item codes keeps its leading zeros. */
const typed = (columns: Col[], rs: Record<string, unknown>[]) => {
  const numeric = new Set(columns.filter((c) => c.type === "money" || c.type === "qty" || c.type === "int").map((c) => c.key));
  return rs.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, numeric.has(k) && v !== null ? Number(v) : v])));
};
const sum = (rs: Record<string, unknown>[], keys: string[]) => Object.fromEntries(keys.map((k) => [k, rs.reduce((a, r) => a + (Number(r[k]) || 0), 0)]));

const finalIn = (from: string, to: string) => sql`s.status = 'final' and s.statement_date between ${from} and ${to}`;

/**
 * Net profit for a date range, on new-system statements only (Byte statements carry no cost, D-80):
 * sales without VAT - cost of parts sold - expenses (staff expenses included) - technician bonuses - (sales returns - cost of the returned stock).
 * A cancelled statement drops out whole: its sales, its parts cost and its returns.
 * Returns count without the VAT given back with them, as sales count without VAT.
 */
export async function profitSummary(db: Db, from: string, to: string) {
  const [p] = await rows(db, sql`select
      coalesce(sum(s.amount_due_pt) filter (where s.kind <> 'byte'), 0) as "newSalesPt",
      coalesce(sum(coalesce((s.totals->>'taxPt')::bigint, 0)) filter (where s.kind <> 'byte'), 0) as "taxPt",
      coalesce(sum(s.amount_due_pt) filter (where s.kind = 'byte'), 0) as "byteSalesPt",
      (select coalesce(sum(${lineValueSql(sql`-m.qty_milli`, sql`m.unit_cost_pt`)}), 0) from stock_movements m
         left join doc_lines l on m.ref_type = 'doc_line' and l.id = m.ref_id
         join statements s2 on s2.id = coalesce(l.statement_id, case when m.ref_type = 'statement' then m.ref_id end)
         where s2.status = 'final' and s2.kind <> 'byte' and s2.statement_date between ${from} and ${to}) as "cogsPt",
      (select coalesce(sum(e.amount_pt), 0) from expenses e where ${day(sql`e.spent_at`)} between ${from}::date and ${to}::date)
        + (select coalesce(sum(se.amount_pt), 0) from staff_entries se where se.kind = 'expense' and ${day(sql`se.at`)} between ${from}::date and ${to}::date)
        + (select coalesce(sum(sp.base_pt - sp.deduction_pt), 0) from salary_payments sp where ${day(sql`sp.paid_at`)} between ${from}::date and ${to}::date) as "expensesPt",
      (select coalesce(sum(b.amount_pt), 0) from bonuses b where ${day(sql`b.given_at`)} between ${from}::date and ${to}::date) as "bonusesPt",
      (select coalesce(sum(case when k.n + k.tx > 0 then round(rl.value_pt::numeric * k.n / (k.n + k.tx)) else rl.value_pt end), 0)
         from sales_return_lines rl join sales_returns r on r.id = rl.return_id join doc_lines l on l.id = rl.line_id join statements s3 on s3.id = r.statement_id
         cross join lateral (select coalesce((s3.totals->'net'->>l.category::text)::bigint, 0) as n, coalesce((s3.totals->'tax'->>l.category::text)::bigint, 0) as tx) k
         where s3.status = 'final' and s3.kind <> 'byte' and ${day(sql`r.created_at`)} between ${from}::date and ${to}::date) as "returnsPt",
      (select coalesce(sum(${lineValueSql(sql`m.qty_milli`, sql`m.unit_cost_pt`)}), 0) from stock_movements m
         join sales_returns r on m.ref_type = 'sales_return' and r.id = m.ref_id join statements s3 on s3.id = r.statement_id
         where m.kind = 'sales_return' and s3.status = 'final' and s3.kind <> 'byte' and ${day(sql`m.created_at`)} between ${from}::date and ${to}::date) as "returnedCostPt"
    from statements s where ${finalIn(from, to)}`);
  const x = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, Number(v)])) as Record<string, number>;
  x.profitPt = x.newSalesPt - x.taxPt - x.cogsPt - x.expensesPt - x.bonusesPt - (x.returnsPt - x.returnedCostPt);
  return x;
}

/**
 * perm: a report that lives on another screen (the staff screen) and needs that screen's permission instead of report.view.
 * needs: a second permission on top of report.view (the report is all cost or all balances); without it the report is refused and not listed.
 * costKeys / costRow: the columns, totals and summary keys, and the rows, that are cost or profit: left out for a user without cost.view.
 */
type ReportDef = {
  title: string; ranged: boolean; perm?: Action; needs?: Action; costKeys?: string[]; costRow?: (r: Record<string, unknown>) => boolean;
  run: (db: Db, from: string, to: string) => Promise<Omit<Report, "title">>;
};
export const REPORTS: Record<string, ReportDef> = {
  sales: {
    title: "المبيعات والربح", ranged: true, costKeys: ["cogsPt", "returnedCostPt", "profitPt"],
    async run(db, from, to) {
      const net = (c: string) => sql.raw(`coalesce((s.totals->'net'->>'${c}')::bigint, 0)`);
      const rs = await rows(db, sql`select s.statement_date as date, count(*)::int as count,
          sum(${net("labor")}) as labor, sum(${net("part")}) as parts, sum(${net("oil")}) as oils, sum(${net("material")} + ${net("paint")}) as materials, sum(${net("service")}) as services,
          sum(coalesce((s.totals->>'discountPt')::bigint, 0)) as discount, sum(coalesce((s.totals->>'taxPt')::bigint, 0)) as tax, sum(s.amount_due_pt) as total
        from statements s where ${finalIn(from, to)} group by s.statement_date order by s.statement_date`);
      const summary = await profitSummary(db, from, to);
      return {
        rows: rs, summary, totals: sum(rs, ["count", "labor", "parts", "oils", "materials", "services", "discount", "tax", "total"]),
        columns: [
          { key: "date", label: "اليوم", type: "date" }, { key: "count", label: "بيانات", type: "int" }, { key: "labor", label: "المصنعيات", type: "money" },
          { key: "parts", label: "قطع الغيار", type: "money" }, { key: "oils", label: "الزيوت", type: "money" }, { key: "materials", label: "الخامات", type: "money" },
          { key: "services", label: "الخدمات", type: "money" }, { key: "discount", label: "الخصم", type: "money" }, { key: "tax", label: "الضريبة", type: "money" }, { key: "total", label: "الإجمالي", type: "money" },
        ],
        note: summary.byteSalesPt ? "الربح محسوب على بيانات النظام الجديد فقط؛ بيانات بايت بلا تكلفة." : undefined,
      };
    },
  },
  daily: {
    title: "التقرير اليومي", ranged: true, costRow: (r) => r.section === "الربح",
    /** One day (or any period) of money, section by section: sales, what was collected and how, what went out, the drawer, profit, debts, cars. */
    async run(db, from, to) {
      const inRange = (col: SQL) => sql`${day(col)} between ${from}::date and ${to}::date`;
      const one = async (q: SQL) => Object.fromEntries(Object.entries((await rows(db, q))[0] ?? {}).map(([k, v]) => [k, Number(v ?? 0)])) as Record<string, number>;
      const out: { section: string; item: string; count: number | null; amount: number | null }[] = [];
      const add = (section: string, item: string, amount: number | null, count: number | null = null) => out.push({ section, item, count, amount });
      const net = (c: string) => sql.raw(`coalesce((s.totals->'net'->>'${c}')::bigint, 0)`);

      const s = await one(sql`select count(*) as n, sum(s.amount_due_pt) as total, sum(${net("labor")}) as labor, sum(${net("part")}) as part, sum(${net("oil")}) as oil,
          sum(${net("material")} + ${net("paint")}) as material, sum(${net("service")}) as service, sum(coalesce((s.totals->>'discountPt')::bigint, 0)) as discount, sum(coalesce((s.totals->>'taxPt')::bigint, 0)) as tax
        from statements s where ${finalIn(from, to)}`);
      const cancelled = await one(sql`select count(*) as n, sum(s.amount_due_pt) as total from statements s where s.status = 'cancelled' and s.statement_date between ${from} and ${to}`);
      const ret = await one(sql`select count(*) as n, sum(r.total_pt) as total from sales_returns r where ${inRange(sql`r.created_at`)}`);
      add("المبيعات", "البيانات والبيع المباشر", s.total, s.n);
      add("المبيعات", "المصنعيات", s.labor); add("المبيعات", "قطع الغيار", s.part); add("المبيعات", "الزيوت", s.oil); add("المبيعات", "الخامات والدهان", s.material); add("المبيعات", "الخدمات", s.service);
      add("المبيعات", "الخصومات", s.discount); add("المبيعات", "الضريبة", s.tax);
      if (ret.n) add("المبيعات", "مرتجعات المبيعات", ret.total, ret.n);
      if (cancelled.n) add("المبيعات", "بيانات اتلغت", cancelled.total, cancelled.n);

      const pays = await rows(db, sql`select pm.label, p.kind, pm.is_credit as credit, count(*)::int as n, sum(p.amount_pt) as total
        from payments p join payment_methods pm on pm.id = p.method_id where ${inRange(sql`p.paid_at`)}
        group by pm.label, pm.sort, p.kind, pm.is_credit order by p.kind, pm.sort`);
      let collected = 0;
      for (const p of pays) {
        const total = Number(p.total), label = String(p.label);
        if (!p.credit) collected += total;
        add("التحصيل", p.kind === "debt_settlement" ? `تحصيل مديونية · ${label}` : p.kind === "refund" ? `رد فلوس لعميل · ${label}` : p.credit ? `${label} (على الحساب، مش متحصل)` : label, total, Number(p.n));
      }
      add("التحصيل", "إجمالي اللي اتحصّل فعلًا", collected);

      const OUT = "المصروفات والمدفوعات";
      // Each line names how it was paid and where from (phase K): «… · فودافون كاش · من برا الخزنة». An old row has no method, only its source.
      const paid = (method: unknown, fromCash: unknown) => [method, fromCash ? "من خزنة المحل" : "من برا الخزنة"].filter(Boolean).join(" · ");
      for (const e of await rows(db, sql`select ec.name, pm.label as method, e.from_cash, count(*)::int as n, sum(e.amount_pt) as total from expenses e join expense_categories ec on ec.id = e.category_id
          left join payment_methods pm on pm.id = e.payment_method_id
          where ${inRange(sql`e.spent_at`)} group by ec.name, pm.label, e.from_cash order by total desc`)) add(OUT, `مصروفات · ${e.name} · ${paid(e.method, e.from_cash)}`, Number(e.total), Number(e.n));
      // A deduction (خصم) never leaves the drawer: it only lowers a salary, so it is not an outflow.
      // The repayment or debt a salary wrote (salary_id) is part of «المرتبات» below, not a separate staff line.
      const STAFF: Record<string, string> = { expense: "مصروفات الموظفين", advance: "سلف الموظفين", debt: "مديونيات على الموظفين", repayment: "سداد من الموظفين" };
      for (const e of await rows(db, sql`select se.kind, pm.label as method, se.from_cash, count(*)::int as n, sum(se.amount_pt) as total from staff_entries se
          left join payment_methods pm on pm.id = se.payment_method_id
          where se.kind <> 'deduction' and se.salary_id is null and ${inRange(sql`se.at`)} group by se.kind, pm.label, se.from_cash order by se.kind, total desc`)) {
        const label = STAFF[String(e.kind)] ?? String(e.kind);
        add(OUT, e.kind === "debt" ? label : `${label} · ${paid(e.method, e.from_cash)}`, Number(e.total), Number(e.n)); // a debt moves no money
      }
      // Net salaries paid (a cancel counts minus one, with its negative net).
      const sal = await one(sql`select count(*) filter (where sp.reversal_of is null) - count(*) filter (where sp.reversal_of is not null) as n, sum(sp.net_pt) as total
        from salary_payments sp where ${inRange(sql`sp.paid_at`)}`);
      if (sal.n || sal.total) add(OUT, "المرتبات", sal.total, sal.n);
      const b = await one(sql`select count(*) as n, sum(b.amount_pt) as total from bonuses b where ${inRange(sql`b.given_at`)}`);
      if (b.n) add(OUT, "حوافز", b.total, b.n);
      const pw = await one(sql`select count(*) as n, sum(w.amount_pt) as total from partner_withdrawals w where ${inRange(sql`w.taken_at`)}`);
      if (pw.n) add(OUT, "مسحوبات الشركاء", pw.total, pw.n);
      for (const p of await rows(db, sql`select p.payment, count(*)::int as n, sum(p.total_pt) as total from purchases p where p.kind = 'invoice' and p.purchase_date between ${from} and ${to} group by p.payment`))
        add(OUT, p.payment === "credit" ? "مشتريات آجل" : p.payment === "partial" ? "مشتريات جزء مدفوع" : "مشتريات نقدي", Number(p.total), Number(p.n));
      const sp = await one(sql`select count(*) as n, sum(-l.amount_pt) as total from supplier_ledger l where l.kind = 'payment' and ${inRange(sql`l.created_at`)}`);
      if (sp.n) add(OUT, "مدفوعات للموردين", sp.total, sp.n);

      const CASH: Record<string, string> = {
        statement_payment: "تحصيل بيانات", debt_payment: "تحصيل مديونيات", refund: "رد فلوس لعملاء", expense: "مصروفات", supplier_payment: "مدفوعات موردين",
        supplier_refund: "مرتجع من مورد", deposit: "إيداع", withdrawal: "سحب ومسحوبات", salary: "مرتبات",
      };
      let cashNet = 0;
      for (const m of await rows(db, sql`select m.kind, count(*)::int as n, sum(m.amount_pt) as total from cash_movements m where ${inRange(sql`m.moved_at`)} group by m.kind order by sum(m.amount_pt) desc`)) {
        cashNet += Number(m.total);
        add("الخزنة", CASH[String(m.kind)] ?? String(m.kind), Number(m.total), Number(m.n));
      }
      add("الخزنة", "صافي حركة الخزنة", cashNet);
      const diff = await one(sql`select count(*) as n, sum(cs.difference_pt) as total from cash_sessions cs where cs.closed_at is not null and ${inRange(sql`cs.closed_at`)}`);
      if (diff.n) add("الخزنة", "عجز أو زيادة عند القفل", diff.total, diff.n);

      const p = await profitSummary(db, from, to);
      add("الربح", "المبيعات من غير ضريبة", p.newSalesPt - p.taxPt); add("الربح", "تكلفة القطع المباعة", p.cogsPt);
      add("الربح", "المصروفات", p.expensesPt); add("الربح", "الحوافز", p.bonusesPt); add("الربح", "المرتجعات بعد رجوع القطع", p.returnsPt - p.returnedCostPt);
      add("الربح", "صافي الربح", p.profitPt);

      const debt = await one(sql`select sum(amount_pt) filter (where amount_pt > 0 and ${inRange(sql`created_at`)}) as added, sum(-amount_pt) filter (where amount_pt < 0 and ${inRange(sql`created_at`)}) as paid, sum(amount_pt) as now from customer_ledger`);
      const sup = await one(sql`select sum(amount_pt) as now from supplier_ledger`);
      add("المديونيات", "اتسجّل على العملاء", debt.added); add("المديونيات", "اتحصّل من مديونيات العملاء", debt.paid);
      add("المديونيات", "إجمالي مديونيات العملاء النهارده", debt.now); add("المديونيات", "إجمالي المستحق للموردين النهارده", sup.now);

      const cars = await one(sql`select (select count(*) from work_orders w where w.archived_at is null and w.type = 'repair' and ${inRange(sql`w.entered_at`)}) as inn,
          (select count(*) from statements s where ${finalIn(from, to)} and s.work_order_id is not null) as out,
          (select count(*) from work_orders w where w.archived_at is null and w.status in ('open', 'ready')) as now`);
      add("الورشة", "عربيات دخلت", null, cars.inn); add("الورشة", "عربيات اتسلمت", null, cars.out); add("الورشة", "عربيات في الورشة النهارده", null, cars.now);

      return {
        rows: out,
        note: "التحصيل والخزنة بتاريخ الدفع، والمبيعات بتاريخ البيان. «على الحساب» مبيعات مش متحصلة لسه وبتظهر في المديونيات. الأرقام في «المديونيات» و«العربيات في الورشة» بتاعة النهارده مش بتاعة الفترة.",
        columns: [{ key: "section", label: "القسم", type: "text" }, { key: "item", label: "البند", type: "text" }, { key: "count", label: "العدد", type: "int" }, { key: "amount", label: "المبلغ", type: "money" }],
      };
    },
  },
  income: {
    title: "قائمة الدخل", ranged: true, needs: "cost.view",
    /** Profit and loss for the period, the same numbers as profitSummary laid out as an income statement (new-system statements only). */
    async run(db, from, to) {
      const net = (c: string) => sql.raw(`coalesce((s.totals->'net'->>'${c}')::bigint, 0)`);
      const [r] = await rows(db, sql`select sum(${net("labor")}) as labor, sum(${net("part")}) as part, sum(${net("oil")}) as oil, sum(${net("material")} + ${net("paint")}) as material, sum(${net("service")}) as service
        from statements s where ${finalIn(from, to)} and s.kind <> 'byte'`);
      const n = (v: unknown) => Number(v ?? 0);
      const p = await profitSummary(db, from, to);
      const exp = await rows(db, sql`select ec.name, sum(e.amount_pt) as total from expenses e join expense_categories ec on ec.id = e.category_id
        where ${day(sql`e.spent_at`)} between ${from}::date and ${to}::date group by ec.name order by total desc`);
      const [sal] = await rows(db, sql`select coalesce(sum(sp.base_pt - sp.deduction_pt), 0) as total from salary_payments sp where ${day(sql`sp.paid_at`)} between ${from}::date and ${to}::date`);
      const salaries = n(sal.total);
      const staffExp = exp.reduce((a, e) => a - n(e.total), p.expensesPt) - salaries;
      const out: { section: string; item: string; amount: number }[] = [];
      const add = (section: string, item: string, amount: number) => out.push({ section, item, amount });
      add("الإيرادات", "المصنعيات", n(r?.labor)); add("الإيرادات", "قطع الغيار", n(r?.part)); add("الإيرادات", "الزيوت", n(r?.oil)); add("الإيرادات", "الخامات والدهان", n(r?.material)); add("الإيرادات", "الخدمات", n(r?.service));
      add("الإيرادات", "ناقص: مرتجعات المبيعات", -p.returnsPt);
      const revenue = p.newSalesPt - p.taxPt - p.returnsPt;
      add("الإيرادات", "صافي الإيرادات", revenue);
      const cost = p.cogsPt - p.returnedCostPt;
      add("تكلفة المبيعات", "تكلفة القطع المباعة بعد المرتجع", -cost);
      add("تكلفة المبيعات", "مجمل الربح", revenue - cost);
      for (const e of exp) add("المصروفات", e.name as string, -n(e.total));
      if (staffExp) add("المصروفات", "مصروفات الموظفين", -staffExp);
      if (salaries) add("المصروفات", "المرتبات", -salaries);
      if (p.bonusesPt) add("المصروفات", "الحوافز", -p.bonusesPt);
      add("المصروفات", "إجمالي المصروفات", -(p.expensesPt + p.bonusesPt));
      add("النتيجة", "صافي الربح", p.profitPt);
      return {
        rows: out,
        note: p.byteSalesPt ? "قائمة الدخل على بيانات النظام الجديد بس؛ بيانات بايت القديمة مالهاش تكلفة." : "المبالغ من غير ضريبة. السالب = بيتخصم.",
        columns: [{ key: "section", label: "القسم", type: "text" }, { key: "item", label: "البند", type: "text" }, { key: "amount", label: "المبلغ", type: "money" }],
      };
    },
  },
  "top-items": {
    title: "أكثر الأصناف مبيعًا", ranged: true,
    async run(db, from, to) {
      const rs = await rows(db, sql`select max(l.name) as name, max(l.code) as code, sum(l.qty_milli) as qty, sum(${lineValueSql(sql`l.qty_milli`, sql`l.unit_price_pt`)}) as value, count(distinct s.id)::int as statements
        from doc_lines l join statements s on s.id = l.statement_id
        where ${finalIn(from, to)} and l.archived_at is null and l.category not in ('labor', 'service')
        group by coalesce(l.variant_id::text, l.name) order by value desc limit 200`);
      return { rows: rs, totals: sum(rs, ["value"]), columns: [
        { key: "name", label: "الصنف", type: "text" }, { key: "code", label: "الكود", type: "text" }, { key: "qty", label: "الكمية", type: "qty" },
        { key: "statements", label: "بيانات", type: "int" }, { key: "value", label: "المبيعات", type: "money" }] };
    },
  },
  "stock-value": {
    title: "قيمة المخزون", ranged: false, costKeys: ["cost", "value"],
    async run(db) {
      const rs = await rows(db, sql`select i.name_ar as name, i.code, sum(sl.qty_milli) as qty, max(sl.avg_cost_pt) as cost, sum(${lineValueSql(sql`sl.qty_milli`, sql`sl.avg_cost_pt`)}) as value, sum(${lineValueSql(sql`sl.qty_milli`, sql`v.sell_price_pt`)}) as "sellValue"
        from stock_levels sl join item_variants v on v.id = sl.variant_id join items i on i.id = v.item_id
        where sl.qty_milli > 0 and i.archived_at is null group by i.id order by value desc`);
      return { rows: rs, totals: sum(rs, ["value", "sellValue"]), columns: [
        { key: "name", label: "الصنف", type: "text" }, { key: "code", label: "الكود", type: "text" }, { key: "qty", label: "الرصيد", type: "qty" },
        { key: "cost", label: "متوسط التكلفة", type: "money" }, { key: "value", label: "القيمة بالتكلفة", type: "money" }, { key: "sellValue", label: "القيمة بسعر البيع", type: "money" }] };
    },
  },
  "low-stock": {
    title: "أصناف تحت الحد الأدنى", ranged: false,
    async run(db) {
      const onHand = sql<number>`coalesce(${stockLevels.qtyMilli}, 0)`;
      const rs = await db.select({ name: items.nameAr, code: items.code, qty: onHand, min: itemVariants.minQtyMilli, location: items.location })
        .from(itemVariants).innerJoin(items, eq(items.id, itemVariants.itemId)).leftJoin(stockLevels, eq(stockLevels.variantId, itemVariants.id))
        .where(lowStockWhere()).orderBy(sql`${onHand} - ${itemVariants.minQtyMilli}`);
      return { rows: rs, columns: [
        { key: "name", label: "الصنف", type: "text" }, { key: "code", label: "الكود", type: "text" }, { key: "qty", label: "الرصيد", type: "qty" },
        { key: "min", label: "الحد الأدنى", type: "qty" }, { key: "location", label: "المكان", type: "text" }] };
    },
  },
  "slow-movers": {
    title: "الأصناف الراكدة (لم تُصرف 90 يومًا)", ranged: false, costKeys: ["value"],
    async run(db) {
      const rs = await rows(db, sql`select i.name_ar as name, i.code, sum(sl.qty_milli) as qty, sum(${lineValueSql(sql`sl.qty_milli`, sql`sl.avg_cost_pt`)}) as value,
          (select max(${day(sql`m.created_at`)})::text from stock_movements m join item_variants v2 on v2.id = m.variant_id where v2.item_id = i.id and m.qty_milli < 0) as "lastOut"
        from stock_levels sl join item_variants v on v.id = sl.variant_id join items i on i.id = v.item_id
        where sl.qty_milli > 0 and i.archived_at is null and not exists (
          select 1 from stock_movements m join item_variants v2 on v2.id = m.variant_id where v2.item_id = i.id and m.qty_milli < 0 and m.created_at > now() - interval '90 days')
        group by i.id order by value desc`);
      return { rows: rs, totals: sum(rs, ["value"]), note: "يعتمد على الصرف المسجل في النظام الجديد؛ الأصناف المستوردة من بايت تظهر هنا حتى تُصرف أول مرة.", columns: [
        { key: "name", label: "الصنف", type: "text" }, { key: "code", label: "الكود", type: "text" }, { key: "qty", label: "الرصيد", type: "qty" },
        { key: "value", label: "القيمة بالتكلفة", type: "money" }, { key: "lastOut", label: "آخر صرف", type: "date" }] };
    },
  },
  debts: {
    title: "مديونيات العملاء", ranged: false, needs: "customer.viewBalance",
    async run(db) {
      const rs = await rows(db, sql`select c.name, c.mobile, b.balance, (select max(s.statement_date) from statements s where s.customer_id = c.id and s.status = 'final') as "lastStatement"
        from (select customer_id, sum(amount_pt) as balance from customer_ledger group by customer_id having sum(amount_pt) > 0) b join customers c on c.id = b.customer_id
        order by b.balance desc`);
      return { rows: rs, totals: sum(rs, ["balance"]), columns: [
        { key: "name", label: "العميل", type: "text" }, { key: "mobile", label: "الموبايل", type: "text" }, { key: "lastStatement", label: "آخر بيان", type: "date" },
        { key: "balance", label: "المديونية", type: "money" }] };
    },
  },
  suppliers: {
    title: "أرصدة الموردين", ranged: false,
    async run(db) {
      const rs = await rows(db, sql`select sp.name, sp.phone, b.balance from (select supplier_id, sum(amount_pt) as balance from supplier_ledger group by supplier_id having sum(amount_pt) <> 0) b
        join suppliers sp on sp.id = b.supplier_id order by b.balance desc`);
      return { rows: rs, totals: sum(rs, ["balance"]), columns: [
        { key: "name", label: "المورد", type: "text" }, { key: "phone", label: "التليفون", type: "text" }, { key: "balance", label: "الرصيد المستحق له", type: "money" }] };
    },
  },
  expenses: {
    title: "المصروفات حسب البند", ranged: true,
    async run(db, from, to) {
      const rs = await rows(db, sql`select ec.name as category, count(*)::int as count, sum(e.amount_pt) as amount
        from expenses e join expense_categories ec on ec.id = e.category_id where ${day(sql`e.spent_at`)} between ${from}::date and ${to}::date
        group by ec.name
        union all select 'مصروفات الموظفين', count(*)::int, sum(se.amount_pt) from staff_entries se
          where se.kind = 'expense' and ${day(sql`se.at`)} between ${from}::date and ${to}::date having count(*) > 0
        union all select 'المرتبات', (count(*) filter (where sp.reversal_of is null) - count(*) filter (where sp.reversal_of is not null))::int, sum(sp.base_pt - sp.deduction_pt) from salary_payments sp
          where ${day(sql`sp.paid_at`)} between ${from}::date and ${to}::date having sum(sp.base_pt - sp.deduction_pt) <> 0
        order by amount desc`);
      return { rows: rs, totals: sum(rs, ["count", "amount"]), columns: [
        { key: "category", label: "البند", type: "text" }, { key: "count", label: "عدد", type: "int" }, { key: "amount", label: "المبلغ", type: "money" }] };
    },
  },
  people: {
    title: "أداء المهندسين والفنيين", ranged: true, perm: "staff.manage",
    /**
     * Per person, for the cars they were on (engineer = reception engineer; technician = assigned on the work order):
     * cars received in the period, comebacks, cars delivered (final statement in the period), labor and parts of those
     * statements, average days in the shop, and bonuses. A car with two technicians counts for each of them.
     */
    async run(db, from, to) {
      const assigned = (pid: SQL) => sql`join assignments a on a.wid = x.wid and a.pid = ${pid}`;
      const rs = await rows(db, sql`
        with received as (
          select w.id as wid, w.comeback from work_orders w
          where w.archived_at is null and w.type = 'repair' and ${day(sql`w.entered_at`)} between ${from}::date and ${to}::date
        ), delivered as (
          select s.work_order_id as wid, s.totals, extract(epoch from s.created_at - w.entered_at) / 86400 as days
          from statements s join work_orders w on w.id = s.work_order_id where ${finalIn(from, to)}
        ), assignments as (
          select 'u:' || w.reception_user_id::text as pid, w.id as wid from work_orders w where w.reception_user_id is not null
          union all select 't:' || t.technician_id::text, t.work_order_id from work_order_technicians t
        ), people as (
          select 'u:' || u.id::text as pid, u.id as uid, null::uuid as tid, u.display_name as name, case when u.role = 'admin' then 'إدارة' else 'مهندس' end as role from users u
          union all select 't:' || t.id::text, null, t.id, t.name, 'فني' from technicians t
        )
        select * from (
          select p.name, p.role,
            (select count(*) from received x ${assigned(sql`p.pid`)})::int as cars,
            (select count(*) from received x ${assigned(sql`p.pid`)} where x.comeback)::int as comebacks,
            (select count(*) from delivered x ${assigned(sql`p.pid`)})::int as delivered,
            (select coalesce(sum((x.totals->'net'->>'labor')::bigint), 0) from delivered x ${assigned(sql`p.pid`)}) as labor,
            (select coalesce(sum(coalesce((x.totals->'net'->>'part')::bigint, 0) + coalesce((x.totals->'net'->>'oil')::bigint, 0)), 0) from delivered x ${assigned(sql`p.pid`)}) as parts,
            (select coalesce(sum((x.totals->'net'->>'service')::bigint), 0) from delivered x ${assigned(sql`p.pid`)}) as services,
            (select round(avg(x.days)) from delivered x ${assigned(sql`p.pid`)})::int as days,
            (select coalesce(sum(b.amount_pt), 0) from bonuses b where (b.user_id = p.uid or b.technician_id = p.tid) and ${day(sql`b.given_at`)} between ${from}::date and ${to}::date) as bonuses
          from people p
        ) r where r.cars > 0 or r.delivered > 0 or r.bonuses > 0
        order by r.delivered desc, r.cars desc, r.name`);
      return {
        rows: rs, totals: sum(rs, ["labor", "parts", "services", "bonuses"]),
        note: "العربية اللي عليها أكتر من فني بتتحسب لكل واحد فيهم. المصنعيات وقطع الغيار من بيانات العربيات اللي اتسلمت في الفترة.",
        columns: [
          { key: "name", label: "الاسم", type: "text" }, { key: "role", label: "الصفة", type: "text" },
          { key: "cars", label: "عربيات استلمها", type: "int" }, { key: "delivered", label: "عربيات اتسلمت", type: "int" },
          { key: "comebacks", label: "رجعت تاني", type: "int" }, { key: "days", label: "متوسط أيام في الورشة", type: "int" },
          { key: "labor", label: "المصنعيات", type: "money" }, { key: "parts", label: "قطع الغيار والزيوت", type: "money" }, { key: "services", label: "الخدمات", type: "money" }, { key: "bonuses", label: "المكافآت", type: "money" },
        ],
      };
    },
  },
  payroll: {
    title: "كشف المرتبات", ranged: true, perm: "staff.manage",
    /** The salary sheet of the month of `from`, for print and Excel. The extra keys (ids, owed, flags) are for the salary screen. */
    async run(db, from) {
      const rs = (await payrollSheet(db, from.slice(0, 7))).map((r) => ({
        ...r, changedAfterPay: r.changedAfterPay ? 1 : 0, owedAfterPt: r.paymentId ? r.owedPt : owedAfterPt(r),
        status: r.paymentId ? `اتقبض ${cairoDay(new Date(r.paidAt as string)).replaceAll("-", "/")}` : "لسه",
      }));
      return {
        rows: rs, totals: sum(rs, ["basePt", "bonusPt", "deductionPt", "advancePt", "debtPt", "netPt", "owedAfterPt"]),
        note: "الصافي = الأساسي + الحوافز − الخصومات − خصم السلف − قسط المديونية. اللي لسه ما اتقبضش بيظهر بالأرقام الحالية.",
        columns: [
          { key: "name", label: "الاسم", type: "text" }, { key: "job", label: "الوظيفة", type: "text" },
          { key: "basePt", label: "الأساسي", type: "money" }, { key: "bonusPt", label: "الحوافز", type: "money" }, { key: "deductionPt", label: "الخصومات", type: "money" },
          { key: "advancePt", label: "خصم السلف", type: "money" }, { key: "debtPt", label: "قسط المديونية", type: "money" }, { key: "netPt", label: "الصافي", type: "money" },
          { key: "status", label: "الحالة", type: "text" }, { key: "owedAfterPt", label: "عليه بعد المرتب", type: "money" },
        ],
      };
    },
  },
  cash: {
    title: "سجل الصندوق", ranged: true,
    async run(db, from, to) {
      const rs = await rows(db, sql`select ${day(sql`cs.opened_at`)}::text as date, cs.opening_pt as opening, cs.expected_pt as expected, cs.counted_pt as counted, cs.difference_pt as difference, cs.note
        from cash_sessions cs where ${day(sql`cs.opened_at`)} between ${from}::date and ${to}::date order by cs.opened_at`);
      return { rows: rs, totals: sum(rs, ["difference"]), columns: [
        { key: "date", label: "اليوم", type: "date" }, { key: "opening", label: "رصيد الفتح", type: "money" }, { key: "expected", label: "المتوقع", type: "money" },
        { key: "counted", label: "المعدود", type: "money" }, { key: "difference", label: "الفرق", type: "money" }, { key: "note", label: "ملاحظة", type: "text" }] };
    },
  },
};

const omitKeys = (o: Record<string, unknown> | undefined, keys: string[]) => o && Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
/** The report without its cost and profit (D-20: cost.view, «يشوف سعر التكلفة والربح»). */
function withoutCost(r: ReportDef, rep: Omit<Report, "title">): Omit<Report, "title"> {
  const keys = r.costKeys ?? [];
  return {
    ...rep,
    columns: rep.columns.filter((c) => !keys.includes(c.key)),
    rows: rep.rows.filter((x) => !r.costRow?.(x)).map((x) => omitKeys(x, keys)!),
    totals: omitKeys(rep.totals, keys) as Record<string, number> | undefined,
    summary: omitKeys(rep.summary, keys) as Record<string, number> | undefined,
  };
}

export function reportRoutes(app: FastifyInstance, db: Db, auth: preHandlerHookHandler) {
  app.get("/reports", { preHandler: [auth, requirePerm("report.view")] }, async (req) => Object.entries(REPORTS)
    .filter(([, r]) => !r.perm && (!r.needs || can(actorOf(req), r.needs))).map(([id, r]) => ({ id, title: r.title, ranged: r.ranged })));
  app.get("/reports/:id", { preHandler: auth }, async (req) => {
    const { id } = z.object({ id: z.string() }).parse(req.params);
    const r = REPORTS[id];
    if (!r) throw new AppError(404, "not_found", "هذا التقرير غير موجود.");
    await requirePerm(r.perm ?? "report.view")(req);
    const actor = actorOf(req);
    if (r.needs && !can(actor, r.needs)) throw new AppError(403, "forbidden", deniedMessage(r.needs));
    const { from, to } = Q.parse(req.query);
    if (from > to) throw new AppError(422, "bad_range", "تاريخ البداية بعد تاريخ النهاية.");
    const full = await r.run(db, from, to);
    const rep = can(actor, "cost.view") ? full : withoutCost(r, full);
    return { title: r.title, ...rep, rows: typed(rep.columns, rep.rows) };
  });
}
