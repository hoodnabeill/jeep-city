# Phase L: owner's third list (2026-12-09)

## Goal

Five requests from the shop owner:

1. **Suppliers.** Record how much we owe each supplier, enter old invoices from before the system, and pay with a real payment method. Each payment records its date, reference, note and whether it came out of the shop drawer.
2. **Attendance «الحضور والانصراف».** Manual check-in and check-out per employee until the fingerprint machine arrives.
3. **New car form.** The model list «الموديل» gets «+ موديل جديد», the same as the make list already has «+ ماركة جديدة» (`fdfeba6`).
4. **Old prices for engineers.** An engineer must not scroll back through old statements and see every price. The owner sets per user how many of a car's last orders show prices. The default for engineers is 0.
5. **Direct sale «بيع مباشر».**
   - The add-item row and its list use the full width, so a whole item name shows, not a quarter of it.
   - Counter buyers are kept apart from the customer list: type any name and mobile, sell parts or a typed service (car wash…), and pay.
   - Counter sales get their own log and buyer suggestions. They are still statements (numbering, drawer, stock, reports).

## Where this phase starts (checked 2026-12-09, HEAD fdfeba6)

- **Suppliers** (`apps/server/src/modules/purchasing.ts`, `apps/client/src/screens/Suppliers.tsx`):
  - `POST /suppliers` takes `openingBalancePt`, but the new-supplier form never sends it, and suppliers have no edit form.
  - Purchases are «آجل» or «مدفوعة» in full; there is no partial payment.
  - Supplier payments save the method only to decide the drawer. `supplier_ledger` has no method, date, note or reference, so the ledger cannot show how a supplier was paid.
  - There is no way to enter an old invoice without moving stock.
  - Payment methods: cash, instapay, vodafone_cash, card, bank_transfer, credit (`bootstrap.ts`).
- **Attendance:** `/staff/attendance` (`Staff.tsx` `StaffAttendance`) is an empty state that says it is waiting for the fingerprint machine. No table exists.
- **Car model:** free text in `Intake.tsx` and `Customers.tsx`. Makes come from the setting `vehicles.makes` plus `POST /vehicles/makes` (needs customer.manage).
- **Old prices:**
  - `GET /statements`, `GET /statements/:id`, `GET /work-orders/:id` (closed jobs) and `GET /vehicles/:id/history` give prices to anyone logged in with the route's permission.
  - Sync pull sends every statement, statement line and payment with its amounts to every device (`sync.ts` PULL).
  - The one existing price filter is `seesBillPrice` on item prices, with the device wipe `setPriceScope` (`local.ts`).
- **Direct sale** (`DirectSale.tsx`, `POST /direct-sales` in `sales.ts`):
  - It needs an existing customer and catalog parts only (`kind=parts`).
  - A two-column layout leaves the item list squeezed.
  - The picker list is the shared `.picker`.

## Assumptions (owner, please correct)

1. **Supplier balance.** «علينا للمورد» stays the ledger sum.
   - A new supplier's «رصيد قديم علينا» is the opening balance; it can't be edited later. Use «فاتورة قديمة» or a payment to correct it.
   - An old invoice adds to what we owe and never moves stock. It gets its own number series «فاتورة قديمة».
   - It can be entered as already part-paid.
2. **Which invoices are open.** Payments and returns are not tied to one invoice. The invoices tab pays the oldest invoices first (opening balance first), then shows each invoice as مدفوعة / جزء / آجل with what is left.
3. **Supplier payments.**
   - Method: any active non-credit method (كاش، إنستا باي، فودافون كاش، فيزا، تحويل بنكي), plus a date, reference and note.
   - Cash can be «من خزنة المحل» (default; it leaves the drawer) or «من برا الخزنة». Other methods never touch the drawer.
   - Each supplier can keep a usual method and transfer details (account / InstaPay number), shown when paying.
4. **Purchase invoice** payment: آجل، مدفوعة بالكامل، or جزء مدفوع (amount ≤ total).
5. **Attendance:**
   - One row per employee per day: check-in time, check-out time, note.
   - Buttons stamp the current time. Times can be typed for any day, and a row can be cleared.
   - It is late after the shop start time (setting `attendance.startTime`, default 09:00).
   - A month view shows per employee: days present, late days and hours.
   - New permission `attendance.manage` (default إدارة). The owner can give it to whoever sits at the door.
   - The fingerprint machine will later write to the same table (`source`).
6. **Car models** are kept per make (setting `vehicles.models`). Jeep, Dodge and Chrysler come with their usual models. «+ موديل جديد» adds a model for everyone (needs customer.manage, like makes). An old car's model that is not on the list stays selectable.
7. **Old prices:**
   - **Per user:** «يشوف أسعار آخر كام أمر لكل عربية», a number on the user's permission screen. Empty = all.
   - **Defaults:** new and existing engineer accounts get **0**. Admin accounts get all. Owners always see all.
   - **What counts as an old order:** a saved statement, and the closed work order behind it.
   - **What stays visible:**
     - With N, a car's newest N statements keep their prices. A direct sale counts per buyer record, and all counter sales share one.
     - **Statements saved today stay visible to everyone**, so whoever closes a job can still print and collect it.
     - Open work orders are not "old" and follow the usual price rules.
   - **What hiding looks like:** item names, quantities, dates and numbers stay. Money shows «—», with a line «الأسعار القديمة مخفية لحسابك». Printing a hidden statement is refused.
   - **Offline copy:** a limited user's device keeps no statement prices at all. Pull strips them, and switching to a limited user wipes them from the copy. Offline such a user sees no old prices; online the server applies N.
8. **Direct sale:**
   - The buyer is «عميل كاونتر» by default: a typed name (optional) and mobile, with suggestions from past counter sales, not from the customer list. Choosing «عميل مسجل» picks from the customers as today, and only then may the sale be «آجل».
   - Behind the scenes counter sales hang on one hidden (archived) customer «عميل كاونتر». It never shows in the customers list or search.
   - The statement stores the buyer's name and mobile and shows them in the log, the statements list, the statement screen and the print.
   - Items: any catalog item (parts, oil, labor, services), or a typed line «بند حر» (name, type خدمة / قطعة, price). A typed line needs `labor.free`, the same as on work orders.
   - Layout: one column. Buyer, then a full-width items table with a full-width add row and a tall picker, then a bottom bar with total, method and save.
   - «سجل البيع المباشر» on the same page lists past counter and direct sales: number, date, buyer, items, total, paid. Old-price rules apply.

## Data and API changes

Migration `0019_phase_l.sql`; every column is new and nullable, or has a default, so existing rows stay valid:

- `suppliers`: `payment_method_id text` (FK payment_methods), `payment_details text`.
- `supplier_ledger` (append-only; only new columns): `method_id text`, `reference text`, `note text`, `from_cash boolean`, `paid_at timestamptz`.
- `purchases`: `note text`, `due_date text`, `paid_pt bigint`. `kind` gains `old`, `payment` gains `partial`. `number_series` gets `purchase_old`.
- `attendance` (new): `employee_id`, `day` (YYYY-MM-DD, Cairo), `check_in`, `check_out`, `note`, `source` (`manual`), plus base columns. Unique (employee_id, day).
- `users.price_history_limit integer` (null = all). It is set to 0 for existing non-owner engineers.
- `statements`: `buyer_name text`, `buyer_mobile text`.
- One archived customer «عميل كاونتر» with the fixed id `00000000-0000-7000-8000-00000000c0de`.

Routes:

- **Suppliers:**
  - `POST`/`PATCH /suppliers` take `paymentMethodId` and `paymentDetails`.
  - `POST /suppliers/:id/old-invoices` (supplier.manage; cash.manage when something is paid) is idempotent by body id.
  - `POST /purchases` takes `payment: "partial"` + `paidPt`.
  - `POST /suppliers/:id/payments` takes `paidAt`, `note` and `fromCash`.
  - `GET /suppliers/:id/ledger` returns method, reference, note and the document number.
  - `GET /suppliers/:id/invoices` returns open and paid invoices, paying the oldest first.
- **Attendance:** `GET /attendance?day=`, `PUT /attendance` (upsert by employee+day, absolute values), `GET /attendance/month?month=`. All need `attendance.manage`.
- **Models:** `POST /vehicles/models {make, name}` (customer.manage).
- **Users:** `GET/POST/PATCH /users` carry `priceHistoryLimit`.
- **Old prices:** a server helper `hiddenStatements(db, actor, rows)` is used by `GET /statements`, `GET /statements/:id`, `loadWorkOrder`, `GET /vehicles/:id/history` and `GET /direct-sales`. Sync pull strips statement, payment and statement-line amounts for limited users.
- **Direct sale:**
  - `POST /direct-sales` takes an optional `customerId`, plus `buyerName`, `buyerMobile` and free lines `{name, category, qtyMilli, unitPricePt}`.
  - A counter buyer must pay in full with no «آجل».
  - `GET /direct-sales?q=&from=&to=` lists the sales; `GET /direct-sales/buyers?q=` gives buyer suggestions.

## Screens

- **Suppliers:** new/edit supplier dialog with opening balance, usual method and transfer details. The side panel has tabs «الفواتير» and «كشف الحساب». Buttons: تسجيل دفعة، فاتورة قديمة، فاتورة مشتريات، تعديل. The purchase dialog has a third choice, «جزء مدفوع».
- **Attendance:** a day view (date, one row per active employee: حضور / انصراف buttons or typed times, hours, status, note) and a month view.
- **New car** (reception and customers): a model select with «+ موديل جديد».
- **Users:** a number field for old prices in the permission dialog.
- **Statement, work order, statements list, car history:** «—» and the hidden-price line.
- **Direct sale:** the new layout and the log, as above.

## Acceptance checks

1. A supplier created with «رصيد قديم علينا» 5,000 shows a 5,000 balance, and its ledger has a «رصيد افتتاحي» row.
2. An old invoice of 3,000 with 1,000 paid in cash from the drawer: balance +2,000, stock unchanged, drawer −1,000, invoices tab shows it «جزء» with 2,000 left. Sending the same id again adds nothing.
3. A purchase of 1,000 with «جزء مدفوع» 400 via InstaPay: balance +600, drawer unchanged, ledger shows إنستا باي and the reference.
4. A supplier cash payment «من برا الخزنة» leaves the drawer unchanged; the ledger shows the method, date and note.
5. Attendance: check-in then check-out for one employee today shows both times and the hours. A second PUT with the same values changes nothing. A user without `attendance.manage` gets 403. The month view counts the day.
6. «+ موديل جديد» for Jeep adds the model to the setting for everyone, with no duplicates (case ignored). An engineer can add it.
7. An engineer with limit 0 sees no `amountDuePt` on yesterday's statement in `/statements`. `GET /statements/:id` of that statement has no line prices, totals or payment amounts; that statement's closed work order has no line prices; car history shows no amount. Today's statement keeps its prices. An admin sees everything.
8. With limit 1 that engineer sees the newest statement of a car and not the one before it.
9. Sync pull for a limited user has no `amountDuePt`/`totals` on statements, no `amountPt` on payments and no `unitPricePt` on statement lines; an admin's pull has them.
10. A direct sale with no customer, buyer «أحمد» 01001234567, one catalog part and a typed «غسيل» 200 saves with the counter customer and the buyer stored. Stock goes down for the part only, and the drawer gets the cash. «آجل» is refused for a counter buyer. A typed line without `labor.free` is refused.
11. «عميل كاونتر» does not appear in `/customers` or `/lookup`.
12. `GET /direct-sales/buyers?q=أحم` suggests أحمد with his mobile.
13. The direct-sale add row spans the page width, and the picker shows full item names at desktop width.
14. tsc (client + server) and `npm test` pass; the guide has a line for each item under «آخر التحديثات»; the permission count in `e2e/smoke.js` is raised by one.

## Units (built in this order)

1. `schema`: migration, schema.ts, core permission + helpers. Risky (schema).
2. `suppliers`: server + client + tests. Risky (money).
3. `attendance`: server + client + test.
4. `models`: server + client + test.
5. `old-prices`: server helper, routes, sync, client wipe and display, users screen, tests. Risky (sync).
6. `direct-sale`: server + client + tests. Risky (money, stock).
7. `guide`: Arabic guide and smoke count.
