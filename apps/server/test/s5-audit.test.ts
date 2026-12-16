/** «سجل العمليات» without «يشوف سعر التكلفة والربح»: the rows stay, the cost in them goes (S5, R5). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { egp, qty, uuidv7 } from "@jc/core";
import { setup } from "./helpers";
import { userWith } from "./s5-users";

let t: Awaited<ReturnType<typeof setup>>;
let itemId = "";
const call = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
beforeAll(async () => {
  t = await setup();
  itemId = uuidv7();
  const r = await call("POST", "/items", t.adminToken, { id: itemId, code: "S5-AUD", nameAr: "فلتر زيت تجربة", type: "part", unit: "قطعة",
    variants: [{ grade: "original", sellPricePt: egp(300), openingQtyMilli: qty(4), openingCostPt: egp(175) }] });
  expect(r.statusCode).toBe(201);
});
afterAll(async () => { await t.close(); });

describe("activity log and cost", () => {
  it("an audit viewer without cost.view sees the item row but not its opening cost", async () => {
    const viewer = await userWith(t, ["audit.view"]);
    const rows = (await call("GET", `/audit?entity=item&entityId=${itemId}`, viewer.token)).json() as { action: string; after: unknown }[];
    const created = rows.find((r) => r.action === "item.create")!;
    expect(created).toBeTruthy();
    expect(JSON.stringify(created.after)).toContain("فلتر زيت تجربة");
    expect(JSON.stringify(created.after)).not.toMatch(/openingCostPt|17500/);
  });

  it("a purchase row keeps its number but loses its total (what the parts cost)", async () => {
    const sup = await call("POST", "/suppliers", t.adminToken, { name: "مورد تجربة السجل" });
    expect(sup.statusCode).toBe(201);
    const inv = uuidv7();
    expect((await call("POST", `/suppliers/${sup.json().id}/old-invoices`, t.adminToken, { id: inv, invoiceDate: "2026-12-01", amountPt: egp(4321) })).statusCode).toBe(201);
    const viewer = await userWith(t, ["audit.view"]);
    const row = ((await call("GET", `/audit?entityId=${inv}`, viewer.token)).json() as { action: string; after: Record<string, unknown> | null }[])[0];
    expect(row.action).toBe("supplier.oldInvoice");
    expect(JSON.stringify(row.after)).not.toContain("432100");
    const full = ((await call("GET", `/audit?entityId=${inv}`, t.adminToken)).json() as { after: Record<string, unknown> }[])[0];
    expect(full.after.totalPt).toBe(egp(4321));
  });

  it("the admin with cost.view still sees it", async () => {
    const rows = (await call("GET", `/audit?entity=item&entityId=${itemId}`, t.adminToken)).json() as { action: string; after: unknown }[];
    expect(JSON.stringify(rows.find((r) => r.action === "item.create")!.after)).toContain("openingCostPt");
  });
});
