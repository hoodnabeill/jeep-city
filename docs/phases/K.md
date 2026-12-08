# Phase K: shop flow (owner's second list, 2026-12-07)

## Goal

Six requests from the shop owner:

1. **Staff money movements «تسجيل حركة موظف».** Each سلفة / مسحوبات / مصروف / سداد records who approved it («مين وافق»), where the money came from (the shop drawer «خزنة المحل» or outside it, e.g. the owner's pocket) and how it was paid (كاش، إنستاباي، فودافون كاش، تحويل بنكي).
2. **Reception technicians.** «الفنيين» on the intake screen shows only 3 no matter how many employees were added. Every employee who works on cars must appear.
3. **Job card print.** No technician or engineer names on the printed «كارت الإصلاح».
4. **Outside costs «مصاريف خارج المحل».** Outside work (خراطة …), Uber, food and similar, optionally tied to a work order and optionally billed to the customer.
5. **Customer-supplied parts «قطعة العميل».** The customer brings the part; we charge labor only.
6. **Services «خدمات».** Washing and similar quick services get their own section on statements and prints, next to قطع الغيار and المصنعيات.

## Where this phase starts (checked 2026-12-07, HEAD 32f5edd, v0.2.12)

- **Staff entries:** `staff_entries` has `from_cash` only. It has no approver and no payment method. It is append-only (trigger `staff_entries_append_only`). `POST /staff/entries` (`apps/server/src/modules/staff.ts`) writes a `cash_movements` row only when `fromCash`.
- **Payment methods:** `payment_methods` is seeded by `bootstrap.ts`, one row at a time with `onConflictDoNothing`. The rows are cash (isCash), instapay, vodafone_cash, card «فيزا» and credit «آجل» (isCredit). There is no bank transfer. `GET /payment-methods` needs login only.
- **Technicians, the real cause of «3»:** intake chips (`Intake.tsx`) and the work-order staff dialog read `GET /technicians`, which has no limit. An employee gets a technician row only when «asTechnician» is ticked in the employee form. That tick starts unticked and does not show the current state. Employees added in the employees section without the tick never become technicians. The 3 the owner sees are the 3 that are linked. There is no hard limit in code.
- **The 0012 trigger** `employee_for_new_person` makes an employee file for every new technician (`ON CONFLICT DO NOTHING`).
- **Job card print:** commit 323d97e (in v0.2.12) removed engineer and technician names from the statement and job card prints. `PrintJobCard` in HEAD renders none. The «أعده» line is blank. «وافق عليه» is the customer's estimate approver, not staff.
- **Expenses:** `expenses` and `expense_categories` exist. The income statement sums `expenses`. They have no payment method, no work-order link and no supplier. `POST /expenses` is idempotent and can be queued offline. The cash drawer's expense form posts `fromCash: true` only.
- **Lines:** `doc_lines.category` is the enum `line_category` (labor, part, oil, material, paint). A catalog line takes `category = items.type` (`stock.ts` l.109 `issueToWorkOrder`, offline `local.ts` l.376). Quick labor buttons use the catalog path. Many places treat "not labor" as parts: `lines.tsx` (LinesTable l.122, `jobsOf`, JobCard spares/fluids), `Prints.tsx` (statement and draft), `WorkOrder.tsx` totals strip, `Statement.tsx`, `reports.ts` l.211 and `Reports.tsx` SERIES.
- **Totals** live only in `packages/core/src/totals.ts`. `statements.totals` is a jsonb snapshot, so old snapshots will lack any new key.
- **Settings:** `discounts.categories` defaults to `["labor","part"]` and is stored in `settings(key, value jsonb)`. VAT is `{ enabled, rateBp: Partial<Record<Category, number>> }`.

## Assumptions (owner, please correct)

1. **Approver = a user account** (owner, engineer), picked from the active users. It defaults to whoever records the movement. Old movements show «—».
2. **Payment methods are the shop's existing list** (كاش، إنستا باي، فودافون كاش، فيزا) plus a new «تحويل بنكي». «آجل» is not offered for staff or outside costs. The new method also appears when paying a statement. You can switch it off in Settings.
3. **Source and method together.** «من خزنة المحل» is allowed only with كاش. Any other method is always «من برا الخزنة», and nothing touches the drawer. A cash movement can still be «من برا الخزنة» (the owner paid from his pocket). A request with no method (old screens, offline queue) counts as كاش, exactly as today.
4. **Debt «مديونية» and deduction «خصم»** move no money. They get an approver but no method or source.
5. **Technicians:**
   - The employee form gets a clear switch «بيشتغل على العربيات (يظهر في الفنيين)». It shows the current state and is ON by default for a new file. OFF takes the person off the pickers, and old work orders keep his name.
   - The migration links, once, every live active employee that was added in the employees section (no login account) and whose job mentions فني / مهندس / ميكانيك / كهربا / سمكر / دوكو / عفشة. Others: tick the switch.
   - Engineers with login accounts are not added automatically.
6. **Job card:** HEAD already prints no staff names (since v0.2.12). We think the shop runs an older build, so updating fixes it. This phase adds a check that keeps it so. The work-order screen keeps the names.
7. **Outside costs:**
   - They live in the same expenses table as shop costs, so profit and the daily report count them once.
   - They use their own four categories: «شغل برا / خراطة»، «أوبر ومواصلات»، «أكل»، «أخرى». These show only on «مصاريف خارج المحل», and «مصاريف المحل» shows only its own categories.
   - Billing the customer is decided when you record the cost: «تتحسب على العميل بـ ___ ج» (default = the cost). It adds one «خدمات» line to that open work order. A cost recorded without billing is not billed later from this screen; add a line by hand if needed.
   - Only users with «الخزنة والمصاريف» (cash.manage) record or see outside costs, as with shop costs. No new permission.
8. **Customer part:**
   - Anyone who can add parts to a work order (stock.issue) can add «قطعة العميل»: a name and a quantity, price fixed at 0, no stock movement, no cost.
   - Its price can never be changed (work order or statement edit).
9. **Services:**
   - A labor catalog item gets a «خدمة» switch (Items screen, labor items). Lines added from it after the switch are services. Lines already on work orders keep their kind.
   - The migration marks every labor item whose name contains «غسيل» as a service.
   - VAT on services uses the services rate if set, else the labor rate.
   - Where labor discounts are enabled, service discounts are enabled too (own field on the statement).
   - A statement or print shows the «خدمات» section and its totals only when it has service lines, so old statements print exactly as before.
10. **Reports:**
    - Revenue reports get a «الخدمات» column/series.
    - The daily report's staff movement lines and the movement lists show the method and source.

## Data and API changes

**Migration `0017_phase_k`** (made with `npx drizzle-kit generate --name=phase_k` in `apps/server`, then custom SQL appended with breakpoints). It is one migration for the whole phase. Every new column is nullable or has a default, so all existing rows stay valid. The migrator runs pending migrations in one transaction, so nothing in 0017 may use the value `'service'` in SQL (jsonb strings are fine).

- `ALTER TYPE line_category ADD VALUE 'service'`.
- `staff_entries`:
  - `approved_by uuid null → users`
  - `payment_method_id text null → payment_methods`
  - Adding columns fires no row trigger, so the append-only trigger stays as it is.
- `expense_categories`: `outside boolean not null default false`. Seed the four outside categories with `outside = true` (`WHERE NOT EXISTS` same name and outside and not archived).
- `expenses`:
  - `work_order_id uuid null → work_orders`
  - `supplier text null`
  - `payment_method_id text null → payment_methods`
  - `bill_line_id uuid null → doc_lines`
- `doc_lines`: `customer_supplied boolean not null default false`.
- `items`: `is_service boolean not null default false`. Then `UPDATE items SET is_service = true WHERE type = 'labor' AND name_ar LIKE '%غسيل%'`.
- `payment_methods`: insert `bank_transfer` «تحويل بنكي» (needsReference true, sort 6) `ON CONFLICT DO NOTHING`. Add the same row to `bootstrap.ts` PAYMENT_METHODS.
- `settings`: if `discounts.categories` contains `"labor"` and not `"service"`, append `"service"`. Server default becomes `["labor","part","service"]`.
- **Technician backfill** (one `DO` block). For each employee with `archived_at is null`, `active`, `technician_id is null`, `user_id is null`, and a job match:
  1. Insert a technician (name, phone, active).
  2. Delete the file the 0012 trigger just made for it (`technician_id = new id and id <> e.id`).
  3. Set `e.technician_id`.

  This order avoids `employees_technician_uq`.

**Core `packages/core/src/totals.ts`:**

- `CATEGORIES` gains `service`.
- `Totals` gains `servicesGrossPt` and `servicesNetPt`.
- VAT rate for service = `vatBp.service ?? vatBp.labor ?? 0`.
- Readers of saved snapshots use `?? 0` for `servicesGrossPt`, `servicesNetPt` and `gross.service`.
- Tests in `core.test.ts`.

**API:**

- `POST /staff/entries`:
  - New optional `approvedById` (an active user; default the actor) and `paymentMethodId` (active, not credit; default `cash` for money kinds, null for debt and deduction).
  - `fromCash: true` with a non-cash method returns 422 with an Arabic message.
  - The drawer row is written only when `fromCash` and the method is cash.
- `GET /staff` and `GET /employees/:id` (ledger): each movement adds `approvedByName`, `paymentMethodId`, `paymentMethodLabel` and `fromCash`.
- `PATCH /employees/:id`: `asTechnician: false` sets the linked technician inactive and keeps the link. The file returns `technicianActive`, already the case.
- `POST /work-orders/:id/lines`:
  - New `customerSupplied: true` with `name` and `qtyMilli`.
  - It is allowed with stock.issue and runs before the free-price permission check.
  - It saves category `part`, price 0, no item or variant, no stock move.
  - The free-line `category` enum gains `service`.
- `PATCH /work-orders/:id/lines/:lineId` and statement edit refuse a non-zero price on a customer-supplied line (422).
- Catalog line category = `service` when `items.is_service`, else `items.type`: in `issueToWorkOrder` and in offline `local.ts`. `GET /catalog?kind=labor` returns `isService`. Items create/edit accepts `isService` (labor only).
- Expenses routes:
  - `GET /expense-categories` returns `outside`.
  - `GET /expenses` accepts `workOrderId` and returns the new fields plus category name, method label and the work-order number.
  - `POST /expenses` adds optional `workOrderId`, `supplier`, `paymentMethodId` and `billPricePt`. Same method and source rule as staff.
  - `billPricePt` (needs `workOrderId`; the work order must be open) inserts in the same transaction a `service` line on that work order: name = category name plus supplier/note, qty 1, price `billPricePt`. It stores `bill_line_id`.
  - Idempotent as today. Old and queued bodies without the new fields behave exactly as today.

## Screens

- **«تسجيل حركة موظف» dialog (`StaffEntry.tsx`).** It adds «مين وافق» (users, default me) and «اتدفعت إزاي» (methods, default كاش). «خرجت منين» («خزنة المحل» / «من برا الخزنة») shows only for كاش. Debt and deduction hide method and source. The movements table (`Staff.tsx`) and the employee file ledger (`Employees.tsx`) show approver, method and source.
- **Employees form (`Employees.tsx`).** It gets the switch «بيشتغل على العربيات (يظهر في الفنيين)», which reflects the current state. The list shows a «فني» badge.
- **Intake (`Intake.tsx`).** Under the technician chips, users with staff.manage see a short hint linking to /employees: «فني مش ظاهر؟ فعّل «بيشتغل على العربيات» في ملفه».
- **Work order:**
  - **Lines (`lines.tsx`):**
    - «خدمات» is its own section in the job card and its own LinesTable kind.
    - The parts picker gets «قطعة العميل»: name plus quantity, no price.
    - Customer parts show a «قطعة العميل» badge and 0.
  - **Totals strip (`WorkOrder.tsx`)** gets «الخدمات».
  - **Outside costs panel «مصاريف برا على العربية» (cash.manage only).** It lists the linked outside costs with total and an «اتحسبت على العميل» badge. A button opens the same add dialog prefilled with this work order.
- **Statement (`Statement.tsx`).** A services table, a services discount field (when enabled), and the rows «إجمالي الخدمات» and «صافي الخدمات» when there are service lines.
- **Prints (`Prints.tsx`):**
  - Statement and draft statement: a «الخدمات» `PTable` and its total rows only when there are service lines.
  - Customer parts print with the «قطعة العميل» mark and 0.
  - Job card unchanged.
- **Items (`Items.tsx`).** Labor items get a «خدمة» switch.
- **Settings.** The discounts list gets «الخدمات».
- **Reports (`Reports.tsx` / `reports.ts`).** A services column and series. Service lines are not counted as parts. The daily report's staff and expense lines name the method and source.
- **Menu.** «مصاريف خارج المحل» (`/outside-costs`, under المالية right after «مصاريف المحل», cash.manage):
  - It has the same look as «مصاريف المحل», reusing `ShopCosts` with an `outside` prop: month switcher, tiles per outside category, list.
  - Its dialog adds: work order (optional, open work orders), supplier/workshop, method, source, «تتحسب على العميل».
  - «مصاريف المحل» hides outside categories.
- **Guide** `دليل_الاستخدام.md`: one section per item, plus a line under «آخر التحديثات».

## Permissions

No new permission. The e2e switch count stays as it is.

| Action | Permission |
|---|---|
| Staff movements | staff.manage, as today |
| Outside costs | cash.manage |
| Customer part | stock.issue |
| Service flag on items | item.manage |
| Service discounts | the existing settings rule |

## Acceptance checks

1. `npm run -ws typecheck` (or each workspace's tsc) and `npx vitest run` in `apps/server` and `packages/core` pass.
2. Migration 0017 applies on the demo DB:
   - Every old `staff_entries`, `expenses` and `doc_lines` row is unchanged.
   - `bank_transfer` exists.
   - The four outside categories exist once each.
   - Labor items named «…غسيل…» have `is_service = true`.
   - `discounts.categories` contains `service`.
   - A second run of the custom SQL inserts no duplicates.
3. Core: a service line counts in `gross.service` and `servicesGrossPt`. VAT on it uses the labor rate when no service rate is set. Old totals objects without `service` keys still render (`?? 0`).
4. Staff, an advance by إنستاباي: the cash drawer total does not change, and the movement shows approver, «إنستا باي», «من برا الخزنة».
5. Staff, `fromCash: true` with a non-cash method returns 422.
6. Staff, cash from the drawer: one drawer row, as before. A body without `paymentMethodId` behaves as today.
7. An employee added with job «فني» and the switch left ON appears in the intake chips and the work-order staff dialog. Turning it OFF removes him from both, and old work orders still show his name.
8. The backfill links the matching demo employees with no login. No duplicate employee file appears, and existing `work_order_technicians` rows are untouched.
9. The job-card print of a demo work order that has an engineer and technicians contains none of their names. The work-order screen still shows them.
10. Outside cost, «خراطة» 300 ج cash from the drawer, linked to an open work order and billed at 400:
    - one drawer row of −300
    - one `service` line of 400 on that work order
    - the panel shows it with «اتحسبت على العميل»
    - the income statement counts 300 once
11. Outside cost by فودافون كاش: no drawer row. It is listed only on «مصاريف خارج المحل», not on «مصاريف المحل».
12. A customer part (name, qty 2) is added by engineer karim:
    - The line has price 0 and `customerSupplied`. There is no stock movement and no cost.
    - The statement shows it with «قطعة العميل» and 0, and only labor is charged.
    - PATCH with a price returns 422.
13. Services:
    - A labor item switched to «خدمة» and added from the quick buttons lands in «خدمات» on the work order, the statement, the A4 print and the draft print, with its own subtotal. It is not counted in parts in the reports.
    - The services discount applies.
14. An old statement (no service lines) prints the same as before: no «الخدمات» section or rows.
15. The offline queue: a work-order line and an expense queued with the old body shapes replay without error, and a service catalog line added offline gets category `service`.
16. The guide has sections for items 1–6 and lines under «آخر التحديثات».
