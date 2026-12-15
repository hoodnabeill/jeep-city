import { describe, expect, it } from "vitest";
import { pageCacheKey, pageCacheOwner } from "./index";

const owner = { id: "u-owner", role: "admin" as const, owner: true, permissions: null };
const clerk = { id: "u-clerk", role: "engineer" as const, permissions: ["customer.viewPhone", "statement.create"] };

describe("offline page cache on a shared PC", () => {
  it("a page cached for one user is filed where the next user cannot read it", () => {
    const a = pageCacheKey(pageCacheOwner(owner), "/customers/c1");
    const b = pageCacheKey(pageCacheOwner(clerk), "/customers/c1");
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it("the same user after their permissions changed does not read the old pages", () => {
    const before = pageCacheOwner(clerk);
    expect(pageCacheOwner({ ...clerk, permissions: ["statement.create"] })).not.toBe(before);
    expect(pageCacheOwner({ ...clerk, priceHistoryLimit: 7 })).not.toBe(before);
    // Same rights in another order, or a fresh copy of the same user: same pages.
    expect(pageCacheOwner({ ...clerk, permissions: ["statement.create", "customer.viewPhone"] })).toBe(before);
    expect(pageCacheOwner(JSON.parse(JSON.stringify(clerk)))).toBe(before);
  });

  it("nothing is cached with nobody logged in", () => {
    expect(pageCacheOwner(null)).toBe("");
    expect(pageCacheKey("", "/customers")).toBeNull();
  });

  it("admin-only money and people pages are never kept on the device (D-20)", () => {
    const o = pageCacheOwner(owner);
    for (const p of ["/reports/income?from=2026-12-01", "/reports", "/cash/current", "/cash/movements?session=1", "/expenses?month=2026-12", "/partners/summary",
      "/customers/c1/ledger", "/suppliers/s1/ledger", "/suppliers", "/purchases?supplier=s1", "/audit?limit=50", "/users", "/staff/salaries", "/employees/e1", "/bonuses",
      "/sync/pull?since=0", "/auth/me", "/pings/mine", "/push/key",
      // The home page carries the drawer, customer debt and today's sales for report.view; attendance is people data.
      "/dashboard", "/attendance?day=2026-12-16", "/attendance/month?month=2026-12"]) expect(pageCacheKey(o, p), p).toBeNull();
    for (const p of ["/customers/c1", "/customers?q=ali", "/work-orders/w1", "/statements?limit=6", "/items/low-stock", "/alerts", "/usersettings", "/dashboards-x"])
      expect(pageCacheKey(o, p), p).toBe(`cache:${o}:${p}`);
  });
});
