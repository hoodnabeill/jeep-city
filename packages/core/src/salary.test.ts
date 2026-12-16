import { describe, expect, it } from "vitest";
import { egp, owedAfterPt, salaryLine } from "./index";

describe("salary sheet rule (H18)", () => {
  const x = { basePt: egp(6000), bonusPt: egp(500), deductionPt: egp(200), advancePt: egp(1000), debtPt: egp(300), owedPt: egp(2500) };
  it("what the employee owes after this salary: «عليه» minus the advance deduction and the debt installment", () => {
    expect(owedAfterPt(x)).toBe(egp(1200));
    expect(owedAfterPt({ ...x, advancePt: 0, debtPt: 0, owedPt: -egp(50) })).toBe(-egp(50));
  });
  it("net and owed-after come from the same line", () => {
    expect(salaryLine(x).netPt).toBe(egp(5000));
  });
});
