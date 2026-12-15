/**
 * ★ Statement (بيان عميل) totals — the ONE place these formulas live (PLAN §3).
 * Review with the accountant (Aslam). Change a rule here and in totals.test.ts, nowhere else.
 *
 * Categories c: labor (مصنعيات), part (قطع غيار), oil (زيوت), material (خامات), paint (بويات), service (خدمات: washing, outside work)
 *
 *   line value      = round(qty × price)                      half-up to 1 piaster
 *   gross[c]        = Σ line values of category c             إجمالي المصنعيات / إجمالي قطع الغيار …
 *   discount[c]     = amount, or round(gross[c] × % ÷ 100); never more than gross[c], never negative
 *   net[c]          = gross[c] − discount[c]                  صافي المصنعيات / صافي قطع الغيار / صافي الزيوت
 *   tax[c]          = 0, unless VAT is on and the customer is not exempt: round(net[c] × rate[c])
 *                     rate[service] falls back to rate[labor] when not set
 *   إجمالي بيان     = Σ gross[c]
 *   إجمالي خصم      = Σ discount[c]
 *   إجمالي خامات    = net[material]                           (D-09, open with Aslam)
 *   أجمالي المطلوب  = Σ net[c] + Σ tax[c]
 *
 * A line's category comes from its item type unless the line overrides it (D-08: the real statement
 * entered engine oil and materials as parts lines).
 */
import { lineValuePt, mulDivRound, mulDivRoundBig } from "./money";

export const CATEGORIES = ["labor", "part", "oil", "material", "paint", "service"] as const;
export type Category = (typeof CATEGORIES)[number];

export type Discount = { mode: "amount"; valuePt: number } | { mode: "percent"; valueBp: number };
export type TotalsLine = { category: Category; qtyMilli: number; unitPricePt: number };
export type TotalsInput = {
  lines: TotalsLine[];
  discounts?: Partial<Record<Category, Discount>>;
  /** VAT rate per category in basis points; omitted or 0 = no tax (the default, D-11). */
  vatBp?: VatRates;
  taxExempt?: boolean;
};
type PerCat = Record<Category, number>;
export type Totals = {
  gross: PerCat;
  discount: PerCat;
  net: PerCat;
  tax: PerCat;
  laborGrossPt: number;      // إجمالي المصنعيات
  partsGrossPt: number;      // إجمالي قطع الغيار
  discountPt: number;        // إجمالي خصم
  laborNetPt: number;        // صافي المصنعيات
  partsNetPt: number;        // صافي قطع الغيار
  oilsNetPt: number;         // صافي الزيوت
  materialsPt: number;       // إجمالي خامات
  servicesGrossPt: number;   // إجمالي الخدمات
  servicesNetPt: number;     // صافي الخدمات
  statementGrossPt: number;  // إجمالي بيان
  taxPt: number;
  amountDuePt: number;       // أجمالي المطلوب
  /** The VAT rates the statement was saved with (null = no VAT); the server adds it so an edit keeps them. */
  vatBp?: VatRates | null;
};
export type VatRates = Partial<Record<Category, number>>;

const zero = (): PerCat => ({ labor: 0, part: 0, oil: 0, material: 0, paint: 0, service: 0 });

const B = BigInt;
const ZERO = B(0);
function intIn(n: number, what: string): bigint {
  if (!Number.isSafeInteger(n)) throw new RangeError(`${what} must be a safe integer, got ${n}`);
  return B(n);
}

function discountBig(gross: bigint, d?: Discount): bigint {
  if (!d) return ZERO;
  const raw = d.mode === "amount" ? intIn(d.valuePt, "discount") : mulDivRoundBig(gross, intIn(d.valueBp, "discount"), B(10_000));
  if (raw < ZERO) throw new RangeError("discount cannot be negative");
  return raw < gross ? raw : gross;
}

export function discountPt(grossPt: number, d?: Discount): number {
  return Number(discountBig(intIn(grossPt, "gross"), d));
}

/**
 * The sums run in BigInt, so a big document never throws (a thrown error here blanks the screen). The answer is plain
 * numbers; a total past 2^53 is no longer exact: check totalsInRange before saving one.
 */
export function computeTotals(input: TotalsInput): Totals {
  const g: Record<Category, bigint> = { labor: ZERO, part: ZERO, oil: ZERO, material: ZERO, paint: ZERO, service: ZERO };
  const d = { ...g }, n = { ...g }, x = { ...g };
  for (const l of input.lines) {
    if (l.qtyMilli < 0 || l.unitPricePt < 0) throw new RangeError("line quantity and price must not be negative");
    g[l.category] += mulDivRoundBig(intIn(l.qtyMilli, "qtyMilli"), intIn(l.unitPricePt, "unitPricePt"), B(1000));
  }
  for (const c of CATEGORIES) {
    d[c] = discountBig(g[c], input.discounts?.[c]);
    n[c] = g[c] - d[c];
    const rate = (c === "service" ? input.vatBp?.service ?? input.vatBp?.labor : input.vatBp?.[c]) ?? 0;
    x[c] = rate > 0 && !input.taxExempt ? mulDivRoundBig(n[c], intIn(rate, "vat rate"), B(10_000)) : ZERO;
  }
  const num = (r: Record<Category, bigint>): PerCat => {
    const o = zero();
    for (const c of CATEGORIES) o[c] = Number(r[c]);
    return o;
  };
  const sum = (r: Record<Category, bigint>) => Number(CATEGORIES.reduce((a, c) => a + r[c], ZERO));
  const gross = num(g), discount = num(d), net = num(n), tax = num(x);
  return {
    gross, discount, net, tax,
    laborGrossPt: gross.labor,
    partsGrossPt: gross.part,
    discountPt: sum(d),
    laborNetPt: net.labor,
    partsNetPt: net.part,
    oilsNetPt: net.oil,
    materialsPt: net.material,
    servicesGrossPt: gross.service,
    servicesNetPt: net.service,
    statementGrossPt: sum(g),
    taxPt: sum(x),
    amountDuePt: Number(CATEGORIES.reduce((a, c) => a + n[c] + x[c], ZERO)),
  };
}

/** Every number of the totals is exact (≤ 2^53). A document whose totals are not is refused with LIMIT_MSG.statementTotal. */
export function totalsInRange(t: Totals): boolean {
  for (const v of Object.values(t)) {
    if (v == null) continue; // vatBp: null = saved without VAT
    if (typeof v === "number" ? !Number.isSafeInteger(v) : !Object.values(v).every(Number.isSafeInteger)) return false;
  }
  return true;
}

/**
 * The VAT rates to recompute a saved statement with: the ones it was saved with. An older statement saved before the
 * rates were kept had no VAT if it shows no tax; otherwise undefined = not known, use the current setting.
 */
export function savedVatBp(totals: Partial<Pick<Totals, "vatBp" | "taxPt">> | null | undefined): VatRates | null | undefined {
  if (totals && "vatBp" in totals) return totals.vatBp ?? null;
  return totals?.taxPt ? undefined : null;
}

/**
 * Value of a sales return (مرتجع) from one saved line: qty × price, less the line's share of its category discount
 * (proportional, D-59), plus its share of the category tax. Counted on the running quantity returned from the line
 * (`doneMilli` already returned), so returning a line bit by bit adds up to returning it at once.
 */
export function returnValuePt(
  totals: { gross?: Partial<PerCat>; discount?: Partial<PerCat>; net?: Partial<PerCat>; tax?: Partial<PerCat> },
  line: { category: Category; unitPricePt: number }, doneMilli: number, qtyMilli: number,
): number {
  const c = line.category;
  const g = totals.gross?.[c] ?? 0, d = totals.discount?.[c] ?? 0, n = totals.net?.[c] ?? g - d, tax = totals.tax?.[c] ?? 0;
  const upTo = (q: number) => {
    const gross = lineValuePt(q, line.unitPricePt);
    const net = g > 0 ? gross - mulDivRound(gross, d, g) : gross;
    return net + (n > 0 && tax ? mulDivRound(net, tax, n) : 0);
  };
  return upTo(doneMilli + qtyMilli) - upTo(doneMilli);
}

/**
 * The sales-return screen's sums, from the same returnValuePt the server books with: per line what was sold, already returned
 * and still returnable, the quantity picked and its value, and the total. A pick past what is left is flagged `over` and is worth 0
 * (the server refuses it), so the total never counts it.
 */
export function returnPlan<L extends { id: string; category: Category; qtyMilli: number; unitPricePt: number }>(
  totals: Parameters<typeof returnValuePt>[0], lines: L[], returned: Record<string, number>, picks: Record<string, number>,
) {
  const out = lines.map((l) => {
    const returnedMilli = returned[l.id] ?? 0;
    const leftMilli = Math.max(0, l.qtyMilli - returnedMilli);
    const picked = picks[l.id];
    const qtyMilli = Number.isFinite(picked) && picked > 0 ? picked : 0;
    const over = qtyMilli > leftMilli;
    const valuePt = qtyMilli && !over ? returnValuePt(totals, l, returnedMilli, qtyMilli) : 0;
    return { ...l, soldMilli: l.qtyMilli, returnedMilli, leftMilli, qtyMilli, valuePt, over };
  });
  return { lines: out, totalPt: out.reduce((a, l) => a + l.valuePt, 0), count: out.filter((l) => l.qtyMilli > 0).length, over: out.some((l) => l.over) };
}
