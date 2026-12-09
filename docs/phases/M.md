# Phase M: edit old invoices, new items inside a purchase invoice

Owner request, 2026-12-09. Smallest complete change; reuse what exists. Egyptian Arabic UI text, RTL.

## M1. Edit an old supplier invoice (فاتورة قديمة)

Today an old invoice (`purchases.kind = 'old'`, money only, no lines) can't be changed after saving.

Server (`apps/server/src/modules/purchasing.ts`):
- `PATCH /suppliers/:id/old-invoices/:pid`, preHandler `manage` (supplier.manage). Body (all optional):
  `supplierRef`, `invoiceDate`, `dueDate` (nullable), `note` (nullable), `amountPt` (int, positive).
- 404 if the purchase is not `kind='old'` of that supplier.
- `amountPt` may not go below the amount paid when it was recorded (`purchases.paid_pt`, null = 0): 422 «المبلغ أقل من
  اللي اتدفع وقت تسجيل الفاتورة».
- Update the `purchases` row (also recompute `payment`: credit / partial / paid from `paid_pt` vs new total).
- `supplier_ledger` is APPEND-ONLY (DB trigger). When the amount changes, append ONE row:
  `kind = 'old_invoice_fix'`, `amountPt = new - old` (can be negative), `refType='purchase'`, `refId=pid`, note = «تعديل فاتورة قديمة رقم N».
- `/suppliers/:id/invoices` allocation: today every negative ledger row counts as a payment credit. `old_invoice_fix`
  rows must NOT count as credit (the invoice total already comes from `purchases.total_pt`). Fix the `credit` sum.
- Audit `supplier.oldInvoice.edit` with before/after.
- One transaction. A repeat of the same PATCH (same values) changes nothing and writes no ledger row.
- Tests next to the existing purchasing tests: edit up, edit down, below paid → 422, balance and invoice remaining
  stay consistent (balance = sum of invoice remaining + opening remaining when no other credit).

Client (`apps/client/src/screens/Suppliers.tsx`):
- In the supplier's invoice list, an old invoice row (`kind === 'old'`) gets an «تعديل» button (users with supplier.manage).
- It opens the same dialog as «فاتورة قديمة», filled in, without the «اتدفع منها» payment part, title «تعديل فاتورة قديمة»,
  save → PATCH, toast «تم تعديل الفاتورة.», refresh balance + lists.
- `LEDGER_LABEL.old_invoice_fix = "تعديل فاتورة قديمة"`.

## M2. New item inside a purchase invoice (فاتورة مشتريات)

Today the purchase dialog (`PurchaseDialog` in Suppliers.tsx) only lets you pick items already in the catalog. A supplier
invoice often has items the shop never had.

- Under the item search, a button «+ صنف جديد» (also shown as the last row of the picker when the search finds nothing,
  prefilled with the typed text as the name). Only for users with `item.manage`; others keep today's behaviour.
- It opens a small inline form (in the dialog, not a second modal stacked on top if avoidable): الاسم (required),
  النوع (part/oil/material/paint, default part), الوحدة (default «قطعة»), الجودة (original/copy/used, default original),
  سعر البيع (required, ≥ 0), الكود (optional, hint «يتعمل لوحده لو سبته فاضي»), plus on the line itself الكمية and تكلفة الوحدة.
- «إضافة» creates the item right away with `POST /items` (client-made `id`, no opening qty, `trackStock` true), then adds
  it as a line exactly like a picked catalog hit (qty from the form, cost from the form). Saving the invoice then adds the
  stock as today. If the invoice is cancelled, the item stays in the catalog with 0 stock (fine).
- Server `POST /items`: `code` becomes optional. When missing, generate the next free `N-<n>` code (max existing
  `N-\d+` + 1, inside the transaction; a unique clash is a 409 the client retries once).
- Works for purchase invoices only (not returns: you can't return what you never had).
- Item dialog in Items.tsx keeps code required as today (or optional with the same hint; builder's choice, keep it small).

## M3. Guide

`دليل_الاستخدام.md`: one short paragraph per feature in the suppliers section, and a dated line under «آخر التحديثات» (2026-12-09).

## Checks

- `npm test` (server) and `npm run typecheck`/build for client pass.
- Manual: demo server (`npm --prefix jeep-city-system run dev:server` or the repo's demo script) + client: create old invoice
  1000, pay 300, edit to 600 → balance 300, invoice remaining 300; edit to 200 → 422. New item inside purchase → item exists,
  stock = qty after save, avg cost = unit cost.
- NEVER run against real data (`apps/server/.data/byte*`). Demo data only.
