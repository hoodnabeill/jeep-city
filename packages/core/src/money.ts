/**
 * Money and quantities as integers (D-07). No floats anywhere in stored values.
 *
 *   money     piasters (1 EGP = 100 pt)          suffix `Pt`
 *   quantity  thousandths of a unit (7.5 L = 7500) suffix `Milli`
 *   percent   basis points (12.5 % = 1250 bp)    suffix `Bp`
 */
import { westernDigits } from "./normalize";

export const PT_PER_EGP = 100;
export const MILLI = 1000;
export const BP = 10_000;

function assertInt(n: number, what: string) {
  if (!Number.isSafeInteger(n)) throw new RangeError(`${what} must be a safe integer, got ${n}`);
}

/** a / b rounded half away from zero (half-up for positive values). b > 0. */
export function divRound(a: number, b: number): number {
  assertInt(a, "numerator");
  assertInt(b, "denominator");
  if (b <= 0) throw new RangeError("denominator must be positive");
  const q = Math.trunc(a / b);
  const r = a - q * b;
  if (2 * Math.abs(r) >= b) return a < 0 ? q - 1 : q + 1;
  return q;
}

/** a × b ÷ d in BigInt, rounded half away from zero. d > 0. */
export function mulDivRoundBig(a: bigint, b: bigint, d: bigint): bigint {
  const n = a * b;
  let q = n / d;
  const r = n % d;
  if (BigInt(2) * (r < 0 ? -r : r) >= d) q += n < 0 ? BigInt(-1) : BigInt(1);
  return q;
}

/**
 * a × b ÷ d rounded half away from zero, exact even when a × b is past 2^53 (BigInt for the product).
 * Inputs must be safe integers. The result is a Number; one past 2^53 is no longer exact, so whoever stores it checks Number.isSafeInteger.
 */
export function mulDivRound(a: number, b: number, d: number): number {
  assertInt(a, "a");
  assertInt(b, "b");
  assertInt(d, "denominator");
  if (d <= 0) throw new RangeError("denominator must be positive");
  const p = a * b;
  if (Number.isSafeInteger(p)) return divRound(p, d);
  return Number(mulDivRoundBig(BigInt(a), BigInt(b), BigInt(d)));
}

/** Line value: qty × unit price, rounded half-up to the piaster. */
export function lineValuePt(qtyMilli: number, unitPricePt: number): number {
  assertInt(qtyMilli, "qtyMilli");
  assertInt(unitPricePt, "unitPricePt");
  return mulDivRound(qtyMilli, unitPricePt, MILLI);
}

/** part × bp / 10000, rounded half-up. */
export function percentOf(basePt: number, bp: number): number {
  return mulDivRound(basePt, bp, BP);
}

/** Weighted average cost of (q1 at c1) + (q2 at c2), rounded half-up; exact past 2^53. q1 + q2 > 0. */
export function weightedAvg(q1: number, c1: number, q2: number, c2: number): number {
  for (const n of [q1, c1, q2, c2]) assertInt(n, "weightedAvg input");
  const B = BigInt;
  return Number(mulDivRoundBig(B(q1) * B(c1) + B(q2) * B(c2), B(1), B(q1) + B(q2)));
}


export const egp = (pounds: number) => Math.round(pounds * PT_PER_EGP);
export const qty = (units: number) => Math.round(units * MILLI);

/**
 * What a form field holds → a number. Arabic digits, «٫» and «٬» are read. One rule for the comma (English «,» or Arabic «،»)
 * in every box: groups of three digits after it are thousands («1,500» = 1500, «1,250.5»), one or two digits after a single
 * comma are decimals («1,5» = 1.5). Anything else is NaN, which forms and the server reject. An empty box is 0: callers
 * check for an empty box themselves.
 */
const typed = (x: string | number) => {
  const s = westernDigits(String(x)).replace(/[\s٬]/g, "").replace("٫", ".").replace(/،/g, ",");
  if (!s.includes(",")) return Number(s);
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) return Number(s.replace(/,/g, ""));
  if (/^[+-]?\d*,\d{1,2}$/.test(s)) return Number(s.replace(",", "."));
  return NaN;
};
export const toPt = (x: string | number) => Math.round(typed(x) * PT_PER_EGP);
export const toMilli = (x: string | number) => Math.round(typed(x) * MILLI);
/** A typed percent ("12.5", "١٢٫٥") → basis points. */
export const toBp = (x: string | number) => Math.round(typed(x) * 100);
