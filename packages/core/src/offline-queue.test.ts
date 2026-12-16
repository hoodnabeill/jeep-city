import { describe, expect, it } from "vitest";
import { offlineLabel, settleQueue, undoWrite, type Undo } from "./index";

const ID = "01a28004-9f0d-792b-8c90-52b377c7232e";
const ID2 = "01a28004-9f0d-792b-8c90-52b377c7232f";

describe("one list of writes kept on the device while offline (H11)", () => {
  it("names the counter's writes, refuses the rest", () => {
    expect(offlineLabel("POST", "/customers")).toBe("عميل جديد");
    expect(offlineLabel("POST", `/work-orders/${ID}/lines`)).toBe("إضافة بند");
    expect(offlineLabel("DELETE", `/work-orders/${ID}/lines/${ID2}`)).toBe("حذف بند");
    expect(offlineLabel("POST", "/cash/open")).toBeUndefined();
    expect(offlineLabel("POST", `/statements/${ID}/cancel`)).toBeUndefined();
  });

  it("a user change goes only as a rename", () => {
    expect(offlineLabel("PATCH", `/users/${ID}`, { displayName: "محمود" })).toBe("تغيير اسم مستخدم");
    expect(offlineLabel("PATCH", `/users/${ID}`, { displayName: "محمود", role: "admin" })).toBeUndefined();
    expect(offlineLabel("PATCH", `/users/${ID}`, { active: false })).toBeUndefined();
  });
});

type M = { id: string; tries?: number; label: string };
describe("settling the outbox after a push (C3)", () => {
  const box: M[] = [{ id: "a", label: "1" }, { id: "b", label: "2" }, { id: "c", label: "3", tries: 19 }, { id: "d", label: "4" }];

  it("drops what was saved, moves refusals to the failures with the message, counts server errors", () => {
    const r = settleQueue(structuredClone(box), [], ["a"], [{ id: "b", message: "مرفوض" }], ["d"], 20);
    expect(r.outbox.map((m) => m.id)).toEqual(["c", "d"]);
    expect(r.outbox.find((m) => m.id === "d")?.tries).toBe(1);
    expect(r.failed).toEqual([{ id: "b", label: "2", message: "مرفوض" }]);
    expect(r.rejected.map((m) => m.id)).toEqual(["b"]);
  });

  it("a write the server failed to save too many times goes to the failures", () => {
    const r = settleQueue(structuredClone(box), [], [], [], ["c"], 20);
    expect(r.outbox.map((m) => m.id)).toEqual(["a", "b", "d"]);
    expect(r.failed[0]).toMatchObject({ id: "c", message: "الخادم مقدرش يحفظ التغيير ده." });
  });

  it("works on the outbox as saved on disk: another tab's write is kept, one already settled elsewhere is not doubled", () => {
    const disk: M[] = [...structuredClone(box), { id: "e", label: "من تاب تاني" }];
    const r = settleQueue(disk.filter((m) => m.id !== "b"), [{ id: "b", label: "2", message: "مرفوض" }], ["a"], [{ id: "b", message: "مرفوض" }], [], 20);
    expect(r.outbox.map((m) => m.id)).toEqual(["c", "d", "e"]);
    expect(r.failed).toHaveLength(1);
    expect(r.rejected).toEqual([]);
  });
});

describe("undoing a refused write on the device copy (C4)", () => {
  const copy = () => ({
    customers: [{ id: "c-ghost", name: "شبح" }, { id: "c-real", name: "حقيقي", serverSeq: 7 }],
    workOrders: [{ id: "w1", status: "delivered", complaint: "صوت", serverSeq: 9 }],
    stockLevels: [{ variantId: "v1", qtyMilli: 3000, serverSeq: 4 }],
  } as Record<string, Record<string, unknown>[]>);

  it("drops the rows it added, puts back the fields it changed, gives back the stock it took", () => {
    const m = copy();
    const undo: Undo = { created: [["customers", "c-ghost"]], changed: [{ table: "workOrders", key: "w1", seq: 9, before: { status: "open" } }], stock: [["v1", -2000, 4]] };
    undoWrite(m, undo, []);
    expect(m.customers.map((c) => c.id)).toEqual(["c-real"]);
    expect(m.workOrders[0].status).toBe("open");
    expect(m.stockLevels[0].qtyMilli).toBe(5000);
  });

  it("leaves alone what the server sent since (the server's version is the truth)", () => {
    const m = copy();
    m.customers[0].serverSeq = 12; // the same id came down from the server
    m.workOrders[0].serverSeq = 15;
    m.stockLevels[0].serverSeq = 16;
    undoWrite(m, { created: [["customers", "c-ghost"]], changed: [{ table: "workOrders", key: "w1", seq: 9, before: { status: "open" } }], stock: [["v1", -2000, 4]] }, []);
    expect(m.customers).toHaveLength(2);
    expect(m.workOrders[0].status).toBe("delivered");
    expect(m.stockLevels[0].qtyMilli).toBe(3000);
  });

  it("does not undo a field that a later waiting write changed too, and removes a field that did not exist", () => {
    const m = copy();
    const later: Undo = { changed: [{ table: "workOrders", key: "w1", seq: 9, before: { complaint: "قديم" } }] };
    undoWrite(m, { changed: [{ table: "workOrders", key: "w1", seq: 9, before: { complaint: "أقدم", engineerNotes: undefined } }] }, [later]);
    expect(m.workOrders[0].complaint).toBe("صوت");
    expect("engineerNotes" in m.workOrders[0]).toBe(false);
  });

  it("settings rows are found by key", () => {
    const m = { settings: [{ key: "shop.name", value: "x" }] } as Record<string, Record<string, unknown>[]>;
    undoWrite(m, { created: [["settings", "shop.name"]] }, []);
    expect(m.settings).toEqual([]);
  });
});

describe("a catalog line's category, the same offline (H21)", () => {
  it("a labor item flagged «خدمة» bills as a service, anything else as its type", async () => {
    const { lineCategory } = await import("./index");
    expect(lineCategory({ type: "labor", isService: true })).toBe("service");
    expect(lineCategory({ type: "labor", isService: false })).toBe("labor");
    expect(lineCategory({ type: "part" })).toBe("part");
  });
});
