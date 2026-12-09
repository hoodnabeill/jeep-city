import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { egp, uuidv7 } from "@jc/core";
import { stockLevels } from "../src/db/schema";
import { makeItem, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
const call = (method: "GET" | "POST" | "PATCH", url: string, token: string, payload?: unknown) => t.app.inject({ method, url, headers: t.as(token), payload: payload as object });
const drawer = async () => (await call("GET", "/cash/current", t.adminToken)).json().expectedPt as number;
const supplier = async (body: object = {}) => (await call("POST", "/suppliers", t.adminToken, { name: "مورد الاختبار", ...body })).json().id as string;

beforeAll(async () => { t = await setup(); await call("POST", "/cash/open", t.adminToken, { openingPt: egp(10000) }); });
afterAll(async () => { await t.close(); });

describe("suppliers (phase L)", () => {
  it("opening balance shows in the balance and the ledger; usual method and details are kept", async () => {
    const id = await supplier({ openingBalancePt: egp(5000), paymentMethodId: "instapay", paymentDetails: "01001234567" });
    const list = (await call("GET", "/suppliers", t.adminToken)).json();
    expect(list.find((s: { id: string }) => s.id === id)).toMatchObject({ balancePt: egp(5000), paymentMethodId: "instapay", paymentDetails: "01001234567" });
    const ledger = (await call("GET", `/suppliers/${id}/ledger`, t.adminToken)).json();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "opening", amountPt: egp(5000) });
    expect((await call("POST", "/suppliers", t.adminToken, { name: "مورد تاني", paymentMethodId: "credit" })).statusCode).toBe(422);
    expect((await call("PATCH", `/suppliers/${id}`, t.adminToken, { paymentMethodId: "cash", paymentDetails: null })).statusCode).toBe(200);
  });

  it("old invoice part-paid in cash: balance, no stock, drawer, invoices endpoint, repeat", async () => {
    const id = await supplier({ openingBalancePt: egp(500) });
    const { variantId } = await makeItem(t.db, { code: "L1", name: "قطعة اختبار", type: "part", pricePt: egp(100) });
    const d0 = await drawer();
    const body = { id: uuidv7(), supplierRef: "A-77", invoiceDate: "2026-01-05", dueDate: "2026-02-05", amountPt: egp(3000), paidPt: egp(1000), methodId: "cash", note: "من الدفتر" };
    const r = await call("POST", `/suppliers/${id}/old-invoices`, t.adminToken, body);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ number: 1, totalPt: egp(3000) });
    expect(await drawer()).toBe(d0 - egp(1000));
    const again = await call("POST", `/suppliers/${id}/old-invoices`, t.adminToken, body);
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(body.id);
    expect(await drawer()).toBe(d0 - egp(1000));
    const inv = (await call("GET", `/suppliers/${id}/invoices`, t.adminToken)).json();
    expect(inv.balancePt).toBe(egp(500 + 2000));
    expect(inv.invoices).toHaveLength(1);
    // the 1000 paid goes to the opening balance first (500), then 500 of the invoice
    expect(inv.openingRemainingPt).toBe(0);
    expect(inv.invoices[0]).toMatchObject({ kind: "old", supplierRef: "A-77", totalPt: egp(3000), paidPt: egp(500), remainingPt: egp(2500), status: "partial", dueDate: "2026-02-05" });
    const stock = await t.db.select().from(stockLevels).where(eq(stockLevels.variantId, variantId));
    expect(stock.reduce((a, s) => a + s.qtyMilli, 0)).toBe(0);
    const ledger = (await call("GET", `/suppliers/${id}/ledger`, t.adminToken)).json();
    expect(ledger.map((l: { kind: string }) => l.kind)).toEqual(["opening", "old_invoice", "payment"]);
    expect(ledger[2]).toMatchObject({ methodId: "cash", fromCash: true, purchaseKind: "old", purchaseNumber: 1 });
    expect((await call("POST", `/suppliers/${id}/old-invoices`, t.engineerToken, { ...body, id: uuidv7() })).statusCode).toBe(403);
    expect((await call("POST", `/suppliers/${id}/old-invoices`, t.adminToken, { ...body, id: uuidv7(), paidPt: egp(4000) })).statusCode).toBe(422);
  });

  it("purchase with a part paid by InstaPay leaves the drawer and records method and reference", async () => {
    const id = await supplier();
    const { variantId } = await makeItem(t.db, { code: "L2", name: "قطعة تانية", type: "part", pricePt: egp(100) });
    const d0 = await drawer();
    const line = { variantId, qtyMilli: 1000, unitCostPt: egp(1000) };
    const base = { supplierId: id, purchaseDate: "2026-12-01", lines: [line] };
    expect((await call("POST", "/purchases", t.adminToken, { ...base, id: uuidv7(), payment: "partial", paidPt: egp(1000), paidMethodId: "instapay", paidReference: "x" })).statusCode).toBe(422);
    expect((await call("POST", "/purchases", t.adminToken, { ...base, id: uuidv7(), payment: "partial", paidMethodId: "instapay", paidReference: "x" })).statusCode).toBe(422);
    expect((await call("POST", "/purchases", t.adminToken, { ...base, id: uuidv7(), payment: "partial", paidPt: egp(400), paidMethodId: "instapay" })).statusCode).toBe(422);
    const r = await call("POST", "/purchases", t.adminToken, { ...base, id: uuidv7(), payment: "partial", paidPt: egp(400), paidMethodId: "instapay", paidReference: "IP-991" });
    expect(r.statusCode).toBe(201);
    expect(await drawer()).toBe(d0);
    const list = (await call("GET", "/suppliers", t.adminToken)).json();
    expect(list.find((s: { id: string }) => s.id === id).balancePt).toBe(egp(600));
    const ledger = (await call("GET", `/suppliers/${id}/ledger`, t.adminToken)).json();
    expect(ledger.at(-1)).toMatchObject({ kind: "payment", methodId: "instapay", reference: "IP-991", fromCash: false, amountPt: -egp(400) });
    const inv = (await call("GET", `/suppliers/${id}/invoices`, t.adminToken)).json();
    expect(inv.invoices[0]).toMatchObject({ kind: "invoice", paidPt: egp(400), remainingPt: egp(600), status: "partial" });
  });

  it("a cash payment from outside the drawer leaves the drawer unchanged", async () => {
    const id = await supplier({ openingBalancePt: egp(900) });
    const d0 = await drawer();
    const r = await call("POST", `/suppliers/${id}/payments`, t.adminToken, { id: uuidv7(), methodId: "cash", amountPt: egp(200), fromCash: false, paidAt: "2026-11-20", note: "من جيبي" });
    expect(r.statusCode).toBe(201);
    expect(await drawer()).toBe(d0);
    const ledger = (await call("GET", `/suppliers/${id}/ledger`, t.adminToken)).json();
    expect(ledger.at(-1)).toMatchObject({ methodId: "cash", fromCash: false, note: "من جيبي", balancePt: egp(700) });
    expect(new Date(ledger.at(-1).paidAt).toISOString().slice(0, 10)).toBe("2026-11-20");
    await call("POST", `/suppliers/${id}/payments`, t.adminToken, { id: uuidv7(), methodId: "cash", amountPt: egp(100) });
    expect(await drawer()).toBe(d0 - egp(100));
  });

  it("phase M: edit an old invoice up and down, ledger fix rows, below paid refused, repeat is a no-op", async () => {
    const id = await supplier();
    const body = { id: uuidv7(), invoiceDate: "2026-01-05", amountPt: egp(1000), paidPt: egp(300), methodId: "cash" };
    await call("POST", `/suppliers/${id}/old-invoices`, t.adminToken, body);
    const url = `/suppliers/${id}/old-invoices/${body.id}`;
    const state = async () => (await call("GET", `/suppliers/${id}/invoices`, t.adminToken)).json();
    const fixes = async () => (await call("GET", `/suppliers/${id}/ledger`, t.adminToken)).json().filter((l: { kind: string }) => l.kind === "old_invoice_fix");
    expect((await call("PATCH", url, t.adminToken, { amountPt: egp(600), supplierRef: "B-1", note: "صُحّحت" })).statusCode).toBe(200);
    let s = await state();
    expect(s.balancePt).toBe(egp(300));
    expect(s.invoices[0]).toMatchObject({ totalPt: egp(600), paidPt: egp(300), remainingPt: egp(300), supplierRef: "B-1", note: "صُحّحت", status: "partial" });
    expect(await fixes()).toHaveLength(1);
    expect((await fixes())[0]).toMatchObject({ amountPt: -egp(400), note: expect.stringContaining("تعديل فاتورة قديمة رقم 2") });
    // same values again: nothing written
    await call("PATCH", url, t.adminToken, { amountPt: egp(600) });
    expect(await fixes()).toHaveLength(1);
    // below what was paid when recorded
    const low = await call("PATCH", url, t.adminToken, { amountPt: egp(200) });
    expect(low.statusCode).toBe(422);
    expect(low.json().message ?? low.json().error).toBeTruthy();
    // up, and down to exactly paid (becomes paid)
    await call("PATCH", url, t.adminToken, { amountPt: egp(1500) });
    s = await state();
    expect(s.balancePt).toBe(egp(1200));
    expect(s.invoices[0].remainingPt).toBe(egp(1200));
    await call("PATCH", url, t.adminToken, { amountPt: egp(300) });
    s = await state();
    expect(s).toMatchObject({ balancePt: 0 });
    expect(s.invoices[0]).toMatchObject({ remainingPt: 0, status: "paid" });
    expect(await fixes()).toHaveLength(3);
    expect((await call("PATCH", url, t.engineerToken, { amountPt: egp(400) })).statusCode).toBe(403);
    expect((await call("PATCH", `/suppliers/${id}/old-invoices/${uuidv7()}`, t.adminToken, { amountPt: egp(400) })).statusCode).toBe(404);
  });

  it("phase M: POST /items without a code generates N-<n>", async () => {
    const mk = (nameAr: string, code?: string) => call("POST", "/items", t.adminToken, { id: uuidv7(), nameAr, type: "part", unit: "قطعة", ...(code ? { code } : {}), variants: [{ grade: "original", sellPricePt: egp(10) }] });
    const a = await mk("صنف جديد أول");
    expect(a.statusCode).toBe(201);
    await mk("صنف يدوي", "N-7");
    const b = await mk("صنف جديد تاني");
    const codes = (await call("GET", "/items", t.adminToken)).json().map((i: { code: string }) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["N-1", "N-7", "N-8"]));
    expect(b.statusCode).toBe(201);
  });
});
