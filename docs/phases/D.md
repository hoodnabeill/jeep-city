# Phase D: Salaries and employee files (المرتبات وملفات الموظفين)

## Goal

Every person who works at the shop has an **employee file** (ملف الموظف): name, job, phone, hire date, base monthly salary, notes, and an optional link to a technician and/or a user account. Each month the owner opens one **salary sheet** (كشف المرتبات). It shows, for each employee, the base salary, the month's bonuses, deductions and advances, the debt installment, and the net. The owner pays each line with one tap. The net leaves the cash drawer as a cash movement. Each file also has a **debt ledger** (كشف حساب المديونية) with a running balance of what the employee owes the shop.

The money tables stay append-only and audited, like the other ledgers: a mistake is fixed with an opposite entry, never an edit. There is one `employees` table. The attendance subsystem (`~/.claude/plans/scalable-meandering-finch.md`) will later add its columns (`device_user_id`, `shift_id`) and use the same `GET/POST/PATCH /employees` routes. Attendance itself is **not** built in this phase.

The monthly sheet prints (A4) and exports to Excel through the existing reports machinery (`REPORTS`, `/print/report/:id`, the CSV export).

## Assumptions (owner, please correct)

1. **Monthly salary, paid once a month.** Each employee has one base monthly salary. The owner pays it once per employee per month, usually at month end or in the first days of the next month. Weekly pay (أسبوعية) and daily wages are out of scope. Hourly or overtime pay waits for attendance.
2. **Who is an employee.** Every existing user (engineer, admin) and every technician gets an employee file automatically, linked to them. That covers past entries and the performance report. People with no account and no work-order role (an accountant, a cleaner, a driver) can be added as files with no link. An admin's file (the owner) has base 0 and stays off the sheet until it has money. The owner can stop or archive any file.
3. **New users and technicians get a file by themselves.** A database trigger creates the file when a user or technician is inserted, whichever path inserts them (settings, bootstrap, tests, demo seed). The file's name is copied once. Later renames of the account do not change the file, and the reverse is also true.
4. **What the sheet computes, per employee and month M** (month = Cairo calendar month):
   - **Base** (الأساسي): the file's `baseSalaryPt` today. Once paid, the sheet shows the amount saved on the payment. Changing the base later never changes a paid month.
   - **Bonuses** (حوافز): the sum of `bonuses` dated in M. Bonuses are not paid in cash when recorded (`POST /bonuses` makes no cash movement), so they are paid with the salary.
   - **Deductions** (خصومات / جزاءات): a new staff entry kind `deduction`, dated in M. It takes no cash and does not change «عليه». It only lowers that month's salary. Later, attendance can generate these entries (late, absence).
   - **Advance deduction** (خصم السلف): defaults to the advances dated in M, capped at what the employee owes. The owner can change it from 0 up to «عليه».
   - **Debt installment** (قسط المديونية): defaults to 0. The owner types it, up to «عليه» minus the advance deduction.
   - **Net** (الصافي) = base + bonuses − deductions − advance deduction − debt installment.
5. **Net can't go negative.** The server rejects a payment whose net is below 0 with «الخصومات أكبر من المرتب. قلّل خصم السلف أو القسط.» A net of exactly 0 is allowed (everything deducted).
6. **Paying a salary** writes, in one transaction:
   - one `salary_payments` row that saves base, bonuses, deductions, advance deduction, debt installment and net.
   - when advance deduction + installment > 0, one staff entry `repayment` for that sum, with `from_cash = false` and the note «خصم من مرتب 2026/11». It lowers «عليه» and appears in the debt ledger.
   - when `fromCash` (default on) and net > 0, one `cash_movements` row: `−net`, kind `salary` (new, labelled «مرتب» on the cash screen), `ref_type = 'salary_payment'`.
   - one audit row `staff.salary`.
7. **One payment per employee per month. A mistake is fixed by cancelling it** (إلغاء القبض), not by editing. Cancelling writes a reversal row (`reversal_of` = the payment, every amount negated), an opposite cash movement (+net, only if the original took cash), and one staff entry `debt` (`from_cash = false`, note «إلغاء خصم مرتب 2026/11») that adds back what the salary deducted. Then the month can be paid again. A payment can be cancelled once only.
8. **Profit.** A salary payment counts in profit as **base − deductions**, on the **day it was paid** (the same way expenses count on the day spent). The reversal has the opposite sign. Bonuses are not counted again: they already count on the day they were given. Advances and installments are not an expense: they are money the employee owed. Consequences:
   - The «المبيعات والربح» summary, the income statement and the «المصروفات حسب البند» report get the salaries. The expenses report shows a line «المرتبات», next to «مصروفات الموظفين».
   - **The partners page changes too.** It uses the same `profitSummary`, and `partners.ts:82` applies today's shares to all past profit. Partner balances drop by the salaries paid from now on. That is correct, but it is visible.
   - **No double counting:** from this phase on, salaries are paid from the salary sheet only. If the owner was recording salaries as a general expense under a category like «مرتبات», he stops doing that. The guide says so. The repo seed has no such category; the builder checks the demo DB (`select name from expense_categories`) and reports what it finds. It changes no data.
9. **Bonuses become append-only** (the same `forbid_change` trigger as the other ledgers). No code updates or deletes `bonuses` today (checked: no update, delete or truncate in `apps/server/src`). A wrong bonus is fixed with a deduction entry in the same month.
10. **Permissions: no new switch.** `staff.manage` (Admin) covers employee files, the salary sheet, paying and cancelling, and the debt ledger. Recording a bonus still needs `bonus.manage`. The smoke check stays at **32** switches (Phase C already raised it from 31).
11. **Server only, Admin only, online only.** Employees and salaries are not in `/sync/pull`, like `staff_entries` today. Phones and PCs see them online through the API.
12. **Print and Excel cover the monthly sheet only.** The per-employee debt ledger is shown on screen, with no print or Excel in this phase. A report's `run(db, from, to)` has no employee parameter, and adding one is not worth it yet.
13. **Base salary changes** are edits to the file (not money). They are audited with the before and after values (`employee.update`). The file has no salary history table. The paid amounts are saved on each payment.

## Data and API changes

### Migration `0012_employees`

Edit `apps/server/src/db/schema.ts`, then run `npx drizzle-kit generate --name employees` in `apps/server`. That writes the SQL, `meta/0012_snapshot.json` and the `_journal.json` entry. Then append the hand-written SQL below to the generated file, each statement separated with `--> statement-breakpoint`. After that, touch `apps/server/src/main.ts` and wait for `http://localhost:8787/health`. The tsx watch applies the migration on reload. Every statement must also run under PGlite, because the tests migrate a fresh PGlite.

- **`employees`** (`base()` + `archived()`):
  - `name` text not null, `job` text, `phone` text, `hire_date` text (`YYYY-MM-DD`, like `reminders.due_date`).
  - `base_salary_pt` bigint not null default 0, `notes` text, `active` boolean not null default true.
  - `technician_id` uuid FK, `user_id` uuid FK, each with a **unique** index (one file per technician and per user; null allowed many times).
  - Not append-only: it is a file. Edits are audited.
  - Attendance adds `device_user_id` and `shift_id` later.
- **`salary_payments`** (`base()`, append-only through `forbid_change`):
  - `employee_id` uuid not null FK, `month` text not null (`YYYY-MM`).
  - `base_pt`, `bonus_pt`, `deduction_pt`, `advance_pt`, `debt_pt`, `net_pt` (bigint not null).
  - `paid_at` timestamptz not null, `from_cash` boolean not null, `note` text.
  - `reversal_of` uuid FK to `salary_payments`, with a partial unique index on (`reversal_of`) where it is not null. This is what limits a payment to one cancel.
  - Index on (`employee_id`, `month`).
- **`staff_entries`**: add `employee_id` uuid FK to `employees`, plus `salary_id` uuid FK to `salary_payments` (set on the repayment or debt entry that a payment or cancel wrote). Keep `user_id` and `technician_id`. New entries still fill them from the employee's links, so the people report and old queries keep working. Add an index on (`employee_id`, `at`).
- **`bonuses`**: add `employee_id` uuid FK to `employees`.
- **Hand-written SQL appended to 0012, in this order:**
  1. Backfill the files:
     - `insert into employees (id, name, job, user_id, active, archived_at) select gen_random_uuid(), display_name, case when role = 'admin' then 'إدارة' else 'مهندس' end, id, active, archived_at from users`
     - the same for `technicians`, with `job = 'فني'` and `phone`.
  2. Backfill `staff_entries.employee_id` **with the append-only trigger switched off around it**: `ALTER TABLE staff_entries DISABLE TRIGGER staff_entries_append_only;`, then the `UPDATE ... from employees` matched on `user_id` or `technician_id`, then `ENABLE TRIGGER`.
  3. Backfill `bonuses.employee_id` the same way. It has no trigger yet.
  4. Create the append-only triggers on `bonuses` and `salary_payments`: `CREATE TRIGGER <t>_append_only BEFORE UPDATE OR DELETE ... EXECUTE FUNCTION forbid_change()`.
  5. Create a function `employee_for_new_person()` and two `AFTER INSERT` triggers on `users` and on `technicians`. Each one inserts a linked employee with `on conflict do nothing`. For a technician: `job = 'فني'` and `phone`. For a user: job by role. This covers `createUser` in `bootstrap.ts` (tests and demo), `POST /users` and `POST /technicians` in `modules/admin.ts`.

### Pure rule in `packages/core` (new `src/salary.ts`, exported from the index)

`salaryLine({ basePt, bonusPt, deductionPt, advancePt, debtPt, owedPt })` returns `{ netPt, error? }`. The error is a short Arabic message when:
- `advancePt` or `debtPt` is negative.
- `advancePt + debtPt > owedPt`.
- `netPt < 0`.

`suggestedAdvance(monthAdvancesPt, owedPt) = min(monthAdvancesPt, max(owedPt, 0))`. The server (to validate) and the pay dialog (live net) use the same functions. Vitest in `packages/core/test` (or the existing core test folder).

### Server

- **`apps/server/src/modules/employees.ts`** (new, registered in `routes.ts`, all `staff.manage`):
  - `GET /employees?all=1`: the files, each with `owedPt` (its «عليه»), the linked technician or user name, and whether that technician is active. Archived files are left out unless `all=1`.
  - `POST /employees`: `{ name, job?, phone?, hireDate?, baseSalaryPt, notes?, userId?, technicianId?, asTechnician? }`. With `asTechnician: true` and no `technicianId`, it inserts a technician in the same transaction. The trigger makes that technician's file, and the route then updates that file with the form's fields. The result is one file, linked, with no duplicate. A link already used by another file returns 409 «الحساب ده مربوط بموظف تاني.». Audit `employee.create`.
  - `PATCH /employees/:id`: any field above, plus `active` and `archived`. Turning a file off also sets its linked technician `active = false`, so the technician leaves work-order pickers. The reverse works too. Audit `employee.update` with before and after.
  - `GET /employees/:id`: the file, plus:
    - `ledger`: the staff entries of kinds advance, debt and repayment, oldest first, each with a running `balancePt` (`sum(...) over (order by at, id)`).
    - `salaries`: the salary payments with their reversals.
    - `owedPt`.
- **`apps/server/src/modules/staff.ts`:**
  - `STAFF_KINDS` gains `deduction`, `KIND_LABEL` gets «خصم», and `CASH` has no entry for it.
  - **The «عليه» formula, written out:** `case kind when 'advance' then amt when 'debt' then amt when 'repayment' then -amt else 0 end`. The current `else amt` would count `deduction`, so the formula must name each kind. `expense` and `deduction` are 0.
  - `GET /staff` lists **employees** (not the users ∪ technicians CTE) and joins entries and bonuses on `employee_id`. Each person carries `employeeId`, `userId`, `technicianId`, `name`, `role` (the file's `job`), `active`, the month sums, plus `deductionPt`. Archived files are hidden. Entries union: unchanged, with the person name taken from the employee.
  - `POST /staff/entries` accepts `employeeId`, **or** the old `userId`/`technicianId` (resolved to the file). The refine becomes "exactly one of the three". It fills `employee_id`, `user_id` and `technician_id` from the file. An employee with no links works.
- **`apps/server/src/modules/money.ts` `POST /bonuses`:** accepts `employeeId` as a third choice in the same "exactly one" refine. It resolves to the file and fills all three columns. A bonus posted with `userId` or `technicianId` also gets `employee_id`.
- **Salary routes** (in `staff.ts` or a new `salaries.ts`, all `staff.manage`):
  - One shared function `payrollSheet(db, month)` returns one row per active, non-archived employee with base > 0 **or** any bonus, deduction, advance or payment in the month. Each row has:
    - `employeeId`, `name`, `job`.
    - `basePt`, `bonusPt`, `deductionPt`, `monthAdvancePt`, `owedPt`.
    - `advancePt` (the suggested advance deduction, or the paid one), `debtPt`, `netPt`.
    - `paymentId`, `paidAt`.
    - `changedAfterPay`: true when the live bonuses or deductions differ from the saved ones.
  - `POST /staff/salaries` `{ employeeId, month, advancePt, debtPt, paidAt?, fromCash = true, note? }`:
    - Inside a transaction it locks the file row (`select ... for update`).
    - It refuses with 409 «مرتب الشهر ده اتقبض قبل كده. ألغيه الأول لو فيه غلط.» when a payment for (employee, month) exists with no reversal.
    - It recomputes base, bonuses, deductions and «عليه» from the DB. The client never sends them.
    - It validates with `salaryLine`, then writes what assumption 6 lists.
    - It returns 201 `{ id, netPt }`.
  - `POST /staff/salaries/:id/reverse` `{ note? }`: writes what assumption 7 lists, with audit `staff.salary.reverse`. A second call returns 409 (the unique index). Reversing a reversal returns 422.
- **`apps/server/src/modules/reports.ts`:**
  - New `REPORTS.payroll`: `{ title: "كشف المرتبات", ranged: true, perm: "staff.manage" }`. `run` uses `month = from.slice(0, 7)` and calls `payrollSheet`.
    - Columns: name, job, base, bonuses, deductions, advance deduction, debt installment, net, status («اتقبض 2026/12/01» / «لسه»), owed after.
    - Totals over the money columns, and a `note` that explains net.
    - Extra keys (`employeeId`, `paymentId`, `owedPt`, `monthAdvancePt`, `changedAfterPay`) pass through. `typed()` converts only declared columns, so `run` returns those numbers already as `Number`.
    - It stays off the general `/reports` list (it has `perm`).
  - `profitSummary.expensesPt` adds `(select coalesce(sum(sp.base_pt - sp.deduction_pt), 0) from salary_payments sp where day(sp.paid_at) between from and to)`. Reversals are negative, so they cancel.
  - The «المصروفات حسب البند» report gets a line «المرتبات» (count and sum), built the same way as «مصروفات الموظفين» (around lines 116 and 270).
- Cash and audit labels: `salary` («مرتب») in `CashDrawer.tsx` `KIND`. `staff.salary`, `staff.salary.reverse`, `staff.deduction`, `employee.create` and `employee.update` in `ActivityLog.tsx`.

## Screens

Follow DESIGN.md:
- Panels are white with hairlines and square corners.
- Tables have a Raised Paper header, 54px rows (44px compact), and Barlow tabular money aligned left.
- **One yellow primary button per screen.**
- Badges use square dots.
- The amount-due black band with the yellow figure is used for the net in the pay dialog (the Totals Block idiom).
- Dialogs use the Dialog shadow.
- At 760px, form grids go to one column and tables scroll inside `.table-wrap`.

Reuse `PageHead`, `PageState`, `Panel`, `Money`, `Dialog`, `Field`, `Input`, `Select`, `Switch`, `Badge`, `Segmented`, `EmptyState`, `useApi`, `useAction`, `api`, `toPt`, `useFmt`. Arabic copy in the same Egyptian voice as `Staff.tsx`.

- **Nav** (`shell/sections.ts`, staff section, `/staff` stays **last**):
  - الأداء, then **المرتبات** (`/staff/salaries`, icon `Banknote` or `Wallet`), then السلف والمصروفات, then الحضور والانصراف, then **الموظفين** (`/staff`, the renamed «الفريق»).
  - Update the section `sub`.
- **الموظفين (`/staff`, replaces `StaffTeam`)**: one table of files with these columns: name (with a «موقوف» badge when off), job, phone (Barlow, wa.me link), hire date, base salary, «عليه».
  - Clicking a row opens the file.
  - The primary button is «إضافة موظف». It opens a dialog with these fields: name, job (a free text with suggestions: مهندس، فني، كهربائي، محاسب، عامل), phone, hire date, base salary, notes, and the switch «بيظهر كفني على أوامر الشغل» (`asTechnician`).
  - A toggle shows the archived files.
  - Engineers' login accounts are still managed in المستخدمين. The file only links to them. A hint line says so.
- **ملف الموظف (`/staff/employee/:id`, new route; it cannot collide with the other `/staff/*` tabs)**:
  - The header shows name, job and links (badge «فني على أوامر الشغل» and/or «حساب دخول: username»), with «تعديل» (secondary button).
  - A definition grid (hairline-gapped) holds phone, hire date, base salary and notes.
  - A today-strip of three cells: الأساسي، عليه دلوقتي، آخر مرتب اتقبض.
  - Panel **كشف حساب المديونية**: date, type, note, amount (+ or −) and the running «الرصيد». The newest row is at the bottom with the current balance in bold. The empty state reads «مفيش سلف ولا مديونيات».
  - Panel **المرتبات**: month, net, paid date, from cash or not, and the status «اتلغى» on reversed rows.
  - The primary button is «تسجيل حركة». It opens **the same entry dialog as السلف والمصروفات**, extracted into one shared component, with the employee preset.
  - The edit dialog is the add dialog filled in, plus the active switch and «أرشفة».
- **المرتبات (`/staff/salaries`, new)**:
  - The month picker defaults to the current Cairo month.
  - The sheet table holds the payroll rows from `GET /reports/payroll?from=M-01&to=<last day>`. Money columns use `Money`. The status is a badge: «اتقبض» (success) or «لسه» (neutral). `changedAfterPay` shows a warning badge «فيه حركة بعد القبض».
  - The footer row holds the totals. The employee name links to the file.
  - Header actions: «Excel» (the exported `downloadCsv` from `Reports.tsx`) and «طباعة / PDF» (`/print/report/payroll?from&to`). The only yellow button on this screen is inside the pay dialog, so the header actions stay secondary.
  - Each unpaid row has a «قبض» button. The pay dialog shows:
    - the breakdown in the Totals Block order: الأساسي، + الحوافز، − الخصومات، − خصم السلف، − قسط المديونية.
    - the two editable fields (advance deduction, prefilled with the suggestion; installment, 0), with the hint «عليه دلوقتي X».
    - the date, the note and the switch «خرج من خزنة المحل».
    - the net in the black band with the yellow figure, live through `salaryLine`. The error text appears under the fields, and «قبض» is disabled while there is an error.
  - A paid row has «إلغاء القبض» (danger, ghost). It asks for confirmation in a Dialog («المبلغ هيرجع الخزنة والخصومات هترجع على الموظف») before it calls reverse.
  - Empty month: EmptyState «مفيش مرتبات للشهر ده. حدّد المرتب الأساسي من ملف كل موظف.»
- **السلف والمصروفات (`/staff/money`)**: the people come from employees (key `employeeId`), the kind list gains «خصم» with the hint «خصم أو جزاء من مرتب الشهر. مش بيطلع من الخزنة ومش بيغيّر اللي عليه.», and a column «خصومات الشهر» is added. The names link to the file. The entry dialog is the shared component.
- **Print route** (`App.tsx`): `/print/report/:id` drops its client gate `perm: "report.view"`. The server already checks each report's own `perm` (`staff.manage` for payroll and people). A `staff.manage`-only user can now print the sheet, and anyone else gets the server's 403 on the print page.

## Permissions

No new key. Everything here is `staff.manage` (Admin), except recording a bonus, which stays `bonus.manage`. The server checks each route. `e2e/smoke.js` keeps **32** switches.

## Acceptance checks

1. Migration `0012_employees` is in `meta/_journal.json` with its snapshot, and the demo server applied it (`/health` ok after the reload). On the demo DB:
   - every non-archived user and technician has exactly one linked employee.
   - every `staff_entries` row and every `bonuses` row has `employee_id`.
2. Server test (`apps/server/test/employees.test.ts`):
   - the engineer gets 403 on `GET /employees`, `POST /employees`, `GET /employees/:id`, `POST /staff/salaries` and `GET /reports/payroll`.
   - the fixture ADMIN and ENGINEER users have files, created by the trigger.
   - `POST /technicians` creates a file.
   - `POST /employees` with `asTechnician` creates exactly one technician and one file.
   - linking a user that is already linked gives 409.
   - turning a file off sets its technician inactive.
   - `PATCH` writes an audit row with before and after.
3. Server test: an employee with **no links** can get an advance (`POST /staff/entries` with `employeeId`), a deduction and a bonus (`POST /bonuses` with `employeeId`). A `deduction` does not change `owedPt`. `POST /staff/entries` with `kind: "deduction", fromCash: true` gives 422.
4. Server test, the salary math, for base 6000, bonus 500, deduction 200, advance 1000 in the month, and an older debt 1500:
   - the sheet suggests an advance deduction of 1000 and a net of 5300.
   - paying with an installment of 300 gives net 5000.
   - after paying, `owedPt` drops by 1300, a cash movement of −5000 with kind `salary` exists, the ledger shows the repayment with the right running balance, and the expenses in `/reports/sales` for that day rise by 5800 (base − deductions; the bonus counted once).
   - paying the same month again gives 409.
   - an installment that makes the net negative, or advance + installment above «عليه», gives 422.
5. Server test, cancelling:
   - after `POST /staff/salaries/:id/reverse`, the cash is back (+5000), `owedPt` is back to its earlier value, and the profit expenses are back.
   - the month can be paid again.
   - a second reverse gives 409.
   - `update` or `delete` on `salary_payments` and on `bonuses` throws (append-only).
6. `packages/core` vitest for `salaryLine` and `suggestedAdvance`: the normal case, a net of exactly 0, a negative net, advance + debt > owed, negative inputs, and a cap when the month's advances exceed «عليه».
7. The existing `apps/server/test/staff.test.ts` passes. If a test adds entries to the shared fixture, it updates the count at line 39. The `people` report, the `expenses` report and profit tests still pass.
8. `GET /reports/payroll?from=2026-11-01&to=2026-11-30` returns money columns as numbers, totals, and extra keys as numbers. It is absent from `GET /reports`. `/print/report/payroll?from&to` renders the A4 sheet for `ahmed`. The Excel button downloads a CSV whose header row is the Arabic column labels.
9. UI as `ahmed` (desktop and `PHONE=1` screenshots of `/staff`, `/staff/employee/<id>`, `/staff/salaries`, `/staff/money`):
   - add an employee with no links, set its base, record an advance and a deduction, open المرتبات and pay with an installment. The net in the dialog matches the server's.
   - the row shows «اتقبض», the cash screen shows the movement labelled «مرتب», and the file's ledger shows the running balance.
   - cancel the payment, and the row is back to «لسه».
   - no horizontal page scroll at phone width, no "NaN", "undefined" or empty money cells, and one yellow button per screen.
10. The nav order is الأداء، المرتبات، السلف والمصروفات، الحضور والانصراف، الموظفين. Each tab highlights correctly, including on `/staff/employee/:id`, which highlights الموظفين.
11. `mahmoud` (engineer) sees no staff section, and `#/staff/salaries` shows the no-permission state.
12. These pass: `npx vitest run` in `apps/server` and `packages/core`, `npx tsc --noEmit -p apps/client` with no new errors, and `node e2e/smoke.js`, still with 32 switches, plus checks that `/staff/salaries` and `/staff` render for the admin.
13. `دليل_الاستخدام.md` (Egyptian Arabic) is updated:
    - the staff section gets new subsections for ملف الموظف, المرتبات (how net is computed, قبض, إلغاء القبض, print and Excel) and كشف حساب المديونية.
    - the السلف table gets the «خصم» row.
    - the الفريق subsection is renamed to الموظفين.
    - the profit notes (lines ~334 and ~504) mention salaries.
    - it warns plainly: «متسجّلش المرتبات كمصروف عام بعد كده».
    - the TOC and section table are updated, with a dated line under «آخر التحديثات».
