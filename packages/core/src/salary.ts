/** Salary sheet rule (Phase D): one employee, one month. Money in piasters. The server validates with it and the pay dialog shows the live net. */
export type SalaryLineInput = { basePt: number; bonusPt: number; deductionPt: number; advancePt: number; debtPt: number; owedPt: number };

/** Net = base + bonuses - deductions - advance deduction - debt installment. A net below 0, a negative amount or taking back more than «عليه» is an error. */
export function salaryLine(x: SalaryLineInput): { netPt: number; error?: string } {
  const netPt = x.basePt + x.bonusPt - x.deductionPt - x.advancePt - x.debtPt;
  if (x.advancePt < 0 || x.debtPt < 0) return { netPt, error: "خصم السلف والقسط لازم يكونوا صفر أو أكتر." };
  // «عليه» below 0 (a repayment bigger than the debt) still lets the salary be paid with no deductions.
  if (x.advancePt + x.debtPt > Math.max(x.owedPt, 0)) return { netPt, error: "السلف والقسط أكبر من اللي عليه للمحل." };
  if (netPt < 0) return { netPt, error: "الخصومات أكبر من المرتب. قلّل خصم السلف أو القسط." };
  return { netPt };
}

/** What the employee owes the shop after this salary: «عليه» minus the advance deduction and the debt installment. */
export const owedAfterPt = (x: Pick<SalaryLineInput, "owedPt" | "advancePt" | "debtPt">) => x.owedPt - x.advancePt - x.debtPt;

/** The advance deduction the sheet starts with: the month's advances, capped at what the employee owes. */
export const suggestedAdvance = (monthAdvancesPt: number, owedPt: number) => Math.min(monthAdvancesPt, Math.max(owedPt, 0));
