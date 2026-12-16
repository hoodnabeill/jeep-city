import { describe, expect, it } from "vitest";
import { netByMethod, paidNetPt } from "./index";

describe("net paid per method (H17)", () => {
  it("folds payments and refunds per method, keeps only methods still holding money, first-seen order", () => {
    const rows = [
      { methodId: "cash", amountPt: 50000 },
      { methodId: "instapay", amountPt: 30000, reference: "111", receiverId: "u1" },
      { methodId: "cash", amountPt: -20000 },
      { methodId: "card", amountPt: 10000, reference: "c1" },
      { methodId: "card", amountPt: -10000 },
      { methodId: "instapay", amountPt: 5000, reference: null },
      { methodId: "credit", amountPt: 7000 },
    ];
    expect(netByMethod(rows)).toEqual([
      { methodId: "cash", amountPt: 30000, reference: null, receiverId: null },
      { methodId: "instapay", amountPt: 35000, reference: "111", receiverId: "u1" },
      { methodId: "credit", amountPt: 7000, reference: null, receiverId: null },
    ]);
  });

  it("keeps the last reference typed for a method", () => {
    expect(netByMethod([{ methodId: "card", amountPt: 100, reference: "a" }, { methodId: "card", amountPt: 100, reference: "b" }])[0]!.reference).toBe("b");
  });

  it("paid = the net of the methods holding money, credit (آجل) left out; a method refunded past zero counts nothing", () => {
    const credit = (id: string) => id === "credit";
    expect(paidNetPt([{ methodId: "cash", amountPt: 50000 }, { methodId: "credit", amountPt: 7000 }, { methodId: "cash", amountPt: -10000 }], credit)).toBe(40000);
    expect(paidNetPt([{ methodId: "cash", amountPt: 10000 }, { methodId: "card", amountPt: -5000 }], credit)).toBe(10000);
    expect(paidNetPt([], credit)).toBe(0);
  });
});
