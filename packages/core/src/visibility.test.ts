import { describe, expect, it } from "vitest";
import { roleDefaults } from "./permissions";
import { jobWithoutPrices, PULL_TABLES, pullScope } from "./visibility";

const eng = { role: "engineer" as const };
const custom = (...p: string[]) => ({ role: "engineer" as const, permissions: p });

describe("pullScope: the device copy follows the online gates", () => {
  it("a user with no switches keeps only the shared lists", () => {
    const s = pullScope(custom());
    expect(s).toEqual(expect.arrayContaining(["users", "technicians", "settings"]));
    for (const t of ["customers", "vehicles", "odometerReadings", "workOrders", "docLines", "intakeMarks", "estimateApprovals", "items", "itemVariants", "stockLevels", "statements", "payments", "customers.internalNotes", "users.full"]) expect(s).not.toContain(t);
  });

  it("the engineer's defaults keep everything but the full user list", () => {
    const s = pullScope(eng);
    for (const t of PULL_TABLES) expect(s).toContain(t);
    expect(s).toContain("customers.internalNotes");
    expect(s).not.toContain("users.full");
    expect(pullScope({ role: "admin" })).toContain("users.full");
    expect(pullScope({ role: "engineer", owner: true, permissions: [] })).toContain("users.full");
  });

  it("each table follows its own switch", () => {
    expect(pullScope(custom("customer.manage"))).toEqual(expect.arrayContaining(["customers", "vehicles", "odometerReadings", "statements", "payments", "customers.internalNotes"]));
    expect(pullScope(custom("customer.manage"))).not.toContain("workOrders");
    const intake = pullScope(custom("workOrder.create"));
    expect(intake).toContain("customers");
    expect(intake).not.toContain("customers.internalNotes");
    expect(intake).not.toContain("workOrders");
    expect(pullScope(custom("workOrder.edit"))).toEqual(expect.arrayContaining(["workOrders", "docLines", "intakeMarks", "estimateApprovals", "customers", "statements"]));
    const stock = pullScope(custom("item.view"));
    expect(stock).toEqual(expect.arrayContaining(["items", "itemVariants", "stockLevels", "servicePackages", "packageLines"]));
    expect(stock).not.toContain("customers");
    expect(pullScope(custom(...roleDefaults("engineer").filter((a) => a !== "item.view")))).not.toContain("items");
  });
});

describe("jobWithoutPrices", () => {
  it("drops every amount of a job and marks it hidden", () => {
    const wo = { id: "w", estimatePt: 50000, approvals: [{ id: "a", oldPt: 1000, newPt: 2000, approvedByName: "x" }], lines: [{ id: "l", name: "زيت", unitPricePt: 300, qtyMilli: 1000 }] };
    expect(jobWithoutPrices(wo)).toEqual({
      id: "w", estimatePt: null, pricesHidden: true,
      approvals: [{ id: "a", oldPt: null, newPt: null, approvedByName: "x" }],
      lines: [{ id: "l", name: "زيت", unitPricePt: null, qtyMilli: 1000 }],
    });
  });
});
