# Phase G: UX gauntlet, the rest of the screens

## Goal

Bring every screen the first Tekmetric round did not cover up to the bar of Tekmetric's product screens. That round covered reception, the work order, finance and reports. The bar images are in `.wf/gauntlet/bar/`:

- `reception/jobboard_*` and `reports/*`: page hierarchy and density.
- `wo/estimate_of_work.webp` and `wo/job_line_parts.webp`: list and line density.

The screens in this phase:

- home
- customers and vehicles
- items
- the statements list and the statement
- suppliers and purchasing
- stock counts
- staff and salaries
- settings and users
- the cash drawer and partners
- reminders and alerts
- global search (Ctrl+K)
- the activity log and labels

The phase fixes real UX problems:

- hierarchy: one clear title, one primary action, numbers that line up
- density
- empty, loading and error states
- keyboard flow: Enter submits, rows open with Enter, focus lands in the first field
- error text
- consistency: names and button placement match across screens

**No business logic changes.** No server, schema or permission change.

## Where this phase starts (checked 2026-12-06, screenshots `.wf/gauntlet/ours/G0-*.png`)

- **Home (`Home.tsx`):** only big tiles plus a greeting. The in-shop count pops into the reception tile when it loads. There is no loading or error state. Nothing on the page says what needs attention today. The bell in the top bar knows this (low stock, long stays, due reminders, old debts), but the home page does not.
- **Customers (`Customers.tsx`):** the list has no empty state. A search with no match shows an empty table. The new-customer dialog does not submit on Enter.
- **Alerts (`Alerts.tsx`):**
  - `Row` is defined inside the component, so every row remounts on each render.
  - The in-shop panel has no loading or error gate. It says «لا توجد سيارات متأخرة» while it is still loading.
  - The new-note dialog does not submit on Enter.
- **Statements (`Statements.tsx`):** the credit and paid filter runs on the client over the rows the server returned. The totals cover only those rows.
- **Items (`Items.tsx`):** the page title «المخزن والأصناف» does not match the menu «الأصناف والأرصدة».
- **Suppliers (`Suppliers.tsx`):**
  - «فاتورة مشتريات» and «مرتجع مشتريات» are greyed out when there is no supplier, with no reason shown.
  - The search has no empty state.
  - The table has no `table-wrap`, so it may scroll sideways on a phone.
- **Labels (`Labels.tsx`):** the item search has no loading or empty state.
- **Settings, Users (`Settings.tsx` `UsersSec`):**
  - the table renders `users.data ?? []`, with no loading, error or empty state
  - «مستخدم جديد» is a small secondary button inside the panel, while every other list puts its main action in the page head
- **Staff attendance:** a placeholder until the fingerprint device arrives (by design).
- **Ctrl+K palette (`Shell.tsx`):**
  - Nothing shows while the search runs. The old results stay until the new ones land.
  - «لا توجد نتائج» can flash before the first answer.
- Phase F gave these forms a form id, made when the form opens and reset only after a success: the CashDrawer, Suppliers, Salaries, StaffEntry, Items, CountDetail and Settings dialogs. This phase must not break that.

## Assumptions (owner, please correct)

1. **Data and logic stay the same.** This phase changes how screens look and behave, not what they save. Totals, filters, permissions and the server stay as they are.
2. **Home gets a «النهارده» strip** above the tiles. It shows up to four counts, and each one is a link:
   - cars in the shop, with how many are late
   - reminders due today
   - items below minimum stock (only with `item.view`)
   - old customer debts (only with `customer.viewBalance`)

   The counts come from endpoints that exist today: `/work-orders?status=in_shop`, `/alerts` and `/items/low-stock`. A count shows a grey placeholder while it loads. If its request fails, it shows «—» and the tiles still work. A count of 0 shows calmly («مفيش»), not in warning colour.
3. **The Statements credit/paid filter stays on the client.** Moving it to the server is logic, so it is out of scope. The total line only says plainly that it covers the rows shown («إجمالي البيانات المعروضة»).
4. **The staff attendance placeholder stays** until the fingerprint device is chosen.
5. **The Ctrl+K palette keeps hover-to-select** (standard behaviour). It gets a visible «بيدوّر…» state while the search runs. «لا توجد نتائج» shows only after an answer comes back.
6. **Enter submits a dialog only when its save button is enabled.** It does nothing while a save is in progress, so a double Enter writes one row. This is done per dialog with a `<form onSubmit>`. The shared `Dialog` component does not change, so the work order and reception screens are untouched.
7. **A greyed-out button says why.** Example: «ضيف مورد الأول» under the purchase buttons when there is no supplier. The button stays disabled.
8. **One name per screen:** a page title matches its menu entry. The items page becomes «الأصناف والأرصدة».
9. **The Users screen** puts «مستخدم جديد» in the page head as the primary action, like every other list. Everything else about users stays: the owner lock, forced password change and permission switches.
10. **No new colours, fonts or components.** Units 2 and 3 use existing classes and components only. Only unit 1 may add CSS, in `apps/client/src/app.css`. Nobody edits `packages/ui/src/components.tsx`.

## Data and API changes

None. No migration, no new route, no new field. No new server logic, so no new vitest test.

## Screens

- **Home:**
  - the «النهارده» strip (assumption 2): a skeleton while loading, «—» on error, links to `/reception`, `/alerts`, `/items?low=1` and `/customers?debt=1`
  - the tiles stay below the strip
  - on a phone the strip is a 2×2 grid
- **Ctrl+K:** a searching state, no early «لا توجد نتائج», and stale results are dropped when the query changes.
- **Customers:**
  - an `EmptyState` for no match, with a «عميل جديد» action
  - the new-customer dialog: Enter submits, focus starts in the name field
- **Alerts:**
  - `Row` moves out of the component
  - every panel waits for its own data before it shows its empty text
  - note rows open with Enter
  - the new-note dialog: Enter submits
- **Statements list:** the total says what it covers. Empty, loading and error states as today.
- **Statement:** a hierarchy and consistency pass only: title, status and actions in the page head, money aligned. The save, edit and cancel flows stay the same.
- **Items:**
  - the title matches the menu, on the list and on the detail back link
  - the item dialog keeps its phase F form id
- **Suppliers:**
  - the reason under the disabled buttons
  - an `EmptyState` for no supplier and for no match
  - `table-wrap`, so the phone does not scroll sideways
  - the payment, purchase and return dialogs keep their form ids
- **Counts list and count sheet:** loading and empty states, and keyboard flow in the scan box as today. Approve and cancel behave the same.
- **Labels:** loading and «مفيش صنف بالاسم ده» states for the search.
- **Settings and users:**
  - Users: `PageState` (loading, error with retry), an empty state, and the primary «مستخدم جديد» in the page head
  - settings sections keep their fields
- **Cash drawer, partners, staff, employees, salaries, staff money, activity log:** the same hierarchy pass, with empty, loading and error states where missing, and Enter to submit in dialogs. Money stays integer piastres.

Follow `DESIGN.md` and `PRODUCT.md`: Arabic RTL, the existing `Panel`, `PageHead`, `PageState`, `EmptyState`, `Money` and `Badge`.

## Permissions

No change. The home counts follow the same permissions as the screens they link to. The smoke check stays at **32** switches.

## Acceptance checks

1. Desktop (1440×900) and phone (`PHONE=1`) screenshots of every in-scope route show no sideways scroll. The routes are `/`, `/customers`, a customer file, `/alerts`, `/statements`, a statement, `/items`, an item, `/suppliers`, `/stock-counts`, a count, `/labels`, `/users`, `/settings`, `/cash`, `/partners`, `/staff`, an employee file, `/staff/salaries`, `/staff/money` and `/activity`.
2. The home page shows the «النهارده» strip with the right counts for `ahmed`:
   - in shop: the length of `/work-orders?status=in_shop`
   - due reminders: the length of `/alerts` `reminders`
   - low stock: the length of `/items/low-stock`
   - old debts: the length of `/alerts` `debts`

   For an engineer (`karim`), the debt count is hidden.
3. With `/items/low-stock` aborted (Playwright `page.route`), home shows «—» for that count, and the tiles still open their sections.
4. With `/users` delayed, the Users screen shows the skeleton, not an empty table. With `/users` aborted, it shows the error with «حاول مرة أخرى». «مستخدم جديد» is in the page head.
5. A customer search with no match shows an `EmptyState`, not an empty table.
6. A supplier search with no match shows an `EmptyState`. With `/suppliers` answered `[]` (page.route), the purchase buttons are disabled and a reason is visible.
7. On `/alerts`, with `/work-orders?status=in_shop` delayed, the long-stay panel does not show «لا توجد سيارات متأخرة» before the data lands.
8. In the new-customer and new-note dialogs, pressing Enter in a field saves when the form is valid. Enter does nothing when the save button is disabled.
9. In every dialog that has a phase F form id (expense, deposit and withdrawal, supplier payment, purchase, return, staff entry, salary pay, new item, adjustment, count line, rename), a fast double click or double Enter on save writes exactly one row. The id is made once per open and kept until a success.
10. The items page title and its menu entry both read «الأصناف والأرصدة».
11. In the Ctrl+K palette, typing a query shows a searching state until results arrive. «لا توجد نتائج» appears only after an empty answer. Arrow keys and Enter still open the selected hit.
12. `npx tsc -p apps/client/tsconfig.json --noEmit` is clean.
13. `e2e/smoke.js` passes, still with 32 permission switches.
14. `دليل_الاستخدام.md` describes:
    - the home strip
    - Enter to save in dialogs
    - the Users button move
    - the items name

    A line for phase G is added under «آخر التحديثات».
