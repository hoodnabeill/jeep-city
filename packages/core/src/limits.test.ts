import { describe, expect, it } from "vitest";
import {
  bpError, bpFieldError, computeTotals, lineValuePt, MAX_BP, MAX_PT, MAX_QTY_MILLI, mulDivRound, percentOf, ptError, ptFieldError, qtyError, qtyFieldError, toBp, toMilli, toPt, totalsInRange, weightedAvg,
  type TotalsLine,
} from "./index";

/** Exact reference: round(a × b ÷ d) half away from zero, in BigInt. */
const exact = (a: number, b: number, d: number) => {
  const n = BigInt(a) * BigInt(b), D = BigInt(d);
  let q = n / D;
  const r = n % D;
  if (BigInt(2) * (r < 0 ? -r : r) >= D) q += n < 0 ? BigInt(-1) : BigInt(1);
  return Number(q);
};

describe("money math never overflows on the approved limits (S1)", () => {
  it("prices the biggest line allowed exactly", () => {
    expect(lineValuePt(MAX_QTY_MILLI, MAX_PT)).toBe(100_000_000_000_000);
    expect(lineValuePt(MAX_QTY_MILLI - 1, MAX_PT - 1)).toBe(exact(MAX_QTY_MILLI - 1, MAX_PT - 1, 1000));
  });
  it("still prices a line stored before the limits (huge quantity) without throwing", () => {
    expect(() => lineValuePt(6_221_234_567_890_000, 250_000)).not.toThrow();
    expect(lineValuePt(Number.MAX_SAFE_INTEGER, 3)).toBe(exact(Number.MAX_SAFE_INTEGER, 3, 1000));
  });
  it("keeps half away from zero", () => {
    expect(lineValuePt(1500, 1)).toBe(2);
    expect(lineValuePt(1499, 1)).toBe(1);
    expect(mulDivRound(-5, 1, 10)).toBe(-1);
    expect(mulDivRound(-4, 1, 10) === 0).toBe(true); // divRound gives -0 here, as before
    expect(percentOf(MAX_PT * 1000, 3333)).toBe(exact(MAX_PT * 1000, 3333, 10_000));
    expect(percentOf(Number.MAX_SAFE_INTEGER, MAX_BP)).toBe(Number.MAX_SAFE_INTEGER);
  });
  it("weighted average cost stays exact when quantity × cost is past 2^53", () => {
    expect(weightedAvg(MAX_QTY_MILLI, MAX_PT, MAX_QTY_MILLI, MAX_PT - 2)).toBe(MAX_PT - 1);
    expect(weightedAvg(2000, 100, 1000, 101)).toBe(100); // 300.5... → 100.33 → 100
    expect(weightedAvg(1000, 100, 1000, 101)).toBe(101); // 100.5 → 101
    expect(weightedAvg(8_000_000_000_000_000, MAX_PT, MAX_QTY_MILLI, 1)).toBeGreaterThan(0);
  });
});

describe("computeTotals on the biggest documents (S1)", () => {
  const maxLine = (category: TotalsLine["category"]): TotalsLine => ({ category, qtyMilli: MAX_QTY_MILLI, unitPricePt: MAX_PT });
  it("50 max lines (direct sale) with 100% discount and VAT: no throw, totals in range", () => {
    const lines = Array.from({ length: 50 }, (_, i) => maxLine(i % 2 ? "part" : "labor"));
    const t = computeTotals({ lines, discounts: { labor: { mode: "percent", valueBp: MAX_BP }, part: { mode: "percent", valueBp: 1 } }, vatBp: { part: 1400, labor: 1400 } });
    expect(t.statementGrossPt).toBe(50 * 100_000_000_000_000);
    expect(t.laborNetPt).toBe(0);
    expect(t.partsNetPt).toBe(25 * 100_000_000_000_000 - exact(25 * 100_000_000_000_000, 1, 10_000));
    expect(totalsInRange(t)).toBe(true);
  });
  it("200 max lines (statement edit): no throw, but the total is reported out of range", () => {
    const lines = Array.from({ length: 200 }, () => maxLine("part"));
    let t: ReturnType<typeof computeTotals> | undefined;
    expect(() => { t = computeTotals({ lines, discounts: { part: { mode: "percent", valueBp: 5000 } }, vatBp: { part: 1400 } }); }).not.toThrow();
    expect(totalsInRange(t!)).toBe(false);
    for (const v of [t!.statementGrossPt, t!.amountDuePt, t!.taxPt]) expect(typeof v).toBe("number");
    expect(() => JSON.stringify(t)).not.toThrow();
  });
  it("a job that already holds a huge line (old data) still shows totals", () => {
    const lines: TotalsLine[] = [{ category: "labor", qtyMilli: 6_221_234_567_890_000, unitPricePt: 250_000 }, { category: "part", qtyMilli: 1000, unitPricePt: 5000 }];
    expect(() => computeTotals({ lines, discounts: { labor: { mode: "percent", valueBp: 999_999_999_900 } } })).not.toThrow();
  });
  it("ordinary totals are in range", () => {
    expect(totalsInRange(computeTotals({ lines: [{ category: "part", qtyMilli: 1000, unitPricePt: 5000 }] }))).toBe(true);
  });
});

describe("typed numbers: one comma rule everywhere (E4/H0)", () => {
  it("a comma with one or two digits after it is a decimal point", () => {
    expect(toMilli("1,5")).toBe(1500);
    expect(toPt("2,5")).toBe(250);
    expect(toPt("2,50")).toBe(250);
    expect(toPt("١،٥")).toBe(150); // Arabic digits and Arabic comma
  });
  it("commas in groups of three are thousands", () => {
    expect(toPt("1,500")).toBe(150_000);
    expect(toPt("1,250.5")).toBe(125_050);
    expect(toPt("1,000,000")).toBe(100_000_000);
    expect(toPt("١٬٢٥٠٫٥")).toBe(125_050);
  });
  it("anything else is not a number", () => {
    expect(Number.isNaN(toPt("1,5000"))).toBe(true);
    expect(Number.isNaN(toPt("1,25,0"))).toBe(true);
    expect(Number.isNaN(toPt("1,5.5"))).toBe(true);
  });
  it("percent boxes read the same way", () => {
    expect(toBp("12.5")).toBe(1250);
    expect(toBp("١٢٫٥")).toBe(1250);
    expect(toBp("12,5")).toBe(1250);
    expect(Number.isNaN(toBp("abc"))).toBe(true);
  });
  it("an empty box reads as 0 (callers check for empty themselves)", () => {
    expect(toPt("")).toBe(0);
  });
});

describe("approved input limits (S1)", () => {
  it("quantity at most 100,000 units", () => {
    expect(qtyError(MAX_QTY_MILLI)).toBeNull();
    expect(qtyError(MAX_QTY_MILLI + 1)).toMatch(/100,000/);
    expect(qtyError(Number.NaN)).not.toBeNull();
  });
  it("money at most 10,000,000 EGP either way", () => {
    expect(ptError(MAX_PT)).toBeNull();
    expect(ptError(-MAX_PT)).toBeNull();
    expect(ptError(MAX_PT + 1)).toMatch(/10,000,000/);
    expect(ptError(-MAX_PT - 1)).not.toBeNull();
  });
  it("percent at most 100%", () => {
    expect(bpError(MAX_BP)).toBeNull();
    expect(bpError(MAX_BP + 1)).toMatch(/100/);
    expect(bpError(-1)).not.toBeNull();
  });
});

describe("limit errors on what a box holds", () => {
  it("reads the box like toPt / toMilli / toBp and lets an empty box pass", () => {
    expect(ptFieldError("")).toBeNull();
    expect(ptFieldError("10,000,000")).toBeNull();
    expect(ptFieldError("١٠٠٠٠٠٠٠٫٠١")).not.toBeNull();
    expect(qtyFieldError("6221234567890")).not.toBeNull();
    expect(qtyFieldError("1,5")).toBeNull();
    expect(bpFieldError("100")).toBeNull();
    expect(bpFieldError("99999999999")).not.toBeNull();
    expect(ptFieldError("abc")).not.toBeNull();
  });
});
