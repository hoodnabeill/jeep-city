# Phase C: Price visibility (سعر البيع)

## Goal

The owner can switch the selling price on or off per user, in Settings > المستخدمين > الصلاحيات. With the switch off, the user sees the items list, the item card, the stock screens and the label screen WITHOUT selling prices. The server does not send those prices to that user (the UI only hides). The screens remove the price columns; they do not leave empty cells or "—" holes. Cost already has its own switch (`cost.view`); this phase is about the selling price only.

Billing keeps working: whoever bills (work order lines, statements, direct sales) still gets the prices the bill needs.

## Assumptions (owner, please correct)

1. **New switch `price.view`**, label «يشوف سعر البيع في الأصناف والمخزن», section المخزن. **On by default for both roles.** Today everybody sees selling prices, so nothing changes on deploy until the owner turns the switch off for someone.
2. **The `item.view` label drops "سعر البيع"**: it becomes «يشوف الأصناف والأرصدة».
3. **Whoever manages items sees their prices.** `item.manage` («إضافة وتعديل الأصناف والأسعار») implies the shelf price. You cannot edit a price you cannot see, and the item edit form sends the price on every save.
4. **Billing decision (the important one).** There are two price rules, and both live in `packages/core`, so the server and the screens use the same rule:
   - **Shelf price** (items list, item card, low-stock list, labels, QR preview): `price.view` OR `item.manage`.
   - **Bill price** (the line picker in a work order or direct sale, work order lines, statements, the offline copy on the PC): shelf price OR `statement.create` OR `workOrder.edit` OR `stock.issue`. Adding a part line (`stock.issue`) stores the item price on the work order, so whoever can add a priced line sees the price.
   - **What this means in practice:** engineers hold `statement.create`, `workOrder.edit` and `stock.issue` by default. Turning off ONLY `price.view` for an engineer hides the price on the Items, stock and label screens. That engineer still sees prices while billing: in the line picker, on work-order lines and on statements. A full hide also needs «تعديل أوامر الشغل المفتوحة», «عمل بيان أو بيع مباشر» and «صرف قطع على أمر شغل» turned off. Then the user cannot bill or add part lines at all.
   - **Why:** a biller has to see the price. Once a line is added, its price is on the work order. A picker without prices would not protect anything; it would only slow the biller down. Sending prices to everyone who can search would make the switch meaningless.
5. **Bill documents are not changed.** Work order lines (`unitPricePt`), statement totals, `amountDuePt`, payments and condition-report recommended prices stay visible as today. These pre-existing endpoints are authenticated but have no permission check: `GET /statements`, `GET /statements/:id` and `GET /work-orders/:id/condition`. They are NOT changed in this phase. They are bill documents, not item prices. The owner may ask for a separate gate later.
6. **Cost stays as is.** The margin % column on the item card needs both `cost.view` and the shelf price. The stock value at cost stays under `cost.view`. Reports stay admin-only (`report.view`).
7. **Labels:** `label.print` stays on for both roles. Without the shelf price, the label screen has no price column and no «طباعة السعر على الملصق» toggle, and labels print without a price.
8. **Offline copy on a shared PC.** A user without the bill price gets no `sellPricePt` in `/sync/pull`. The copy on the PC is shared by everyone who logs in on it. When such a user logs in on a PC where an admin synced before, the client deletes `sellPricePt` from its local item variants. When a price-allowed user logs in next, the client pulls everything again from cursor 0. This cleans data already on disk; it is client-side, not server enforcement. The server rule is the pull filter.
9. **Migration for saved custom lists.** A user with a saved custom permission list would lose prices on deploy, because `can()` denies keys missing from the list. A data migration adds `price.view` to every non-null list that has `item.view` and lacks `price.view`. Users with `permissions = null` get it from the role default.

## Data and API changes

- **No schema change.** One data-only migration, `apps/server/drizzle/0011_price_view.sql`, with its `meta/_journal.json` entry. Create it with `npx drizzle-kit generate --custom --name price_view` in `apps/server`, so the journal and snapshot are written.
  ```sql
  UPDATE "users" SET "permissions" = "permissions" || '["price.view"]'::jsonb
  WHERE "permissions" IS NOT NULL AND "permissions" ? 'item.view' AND NOT ("permissions" ? 'price.view');
  ```
  After adding it, touch `apps/server/src/main.ts` and wait for `/health`. tsx watch applies the migration on reload.
- **`packages/core/src/permissions.ts`:**
  - Add `"price.view": BOTH` to `PERMISSIONS` and its `PERMISSION_INFO` entry (section `inventory`).
  - Add `DENIED_MESSAGE["price.view"]` = «سعر البيع مش ظاهر لحسابك. اطلب من الإدارة تفعيله.»
  - Export two pure helpers, `seesShelfPrice(who)` (`price.view || item.manage`) and `seesBillPrice(who)` (`seesShelfPrice || statement.create || workOrder.edit || stock.issue`), exported from `@jc/core`.
- **`apps/server/src/modules/items.ts` `loadItems`:** spread `sellPricePt` out of each variant unless `seesShelfPrice(who)`, the same way `avgCostPt` is gated today. This covers `GET /items`, `/items/low-stock` and `/items/:id`. Write routes are unchanged (they need `item.manage`, which sees the price).
- **`apps/server/src/modules/workorders.ts` `GET /catalog`:** send `sellPricePt` only when `seesBillPrice(actor)`.
- **`apps/server/src/modules/sync.ts`:** `pull(db, who, since, limit)` takes the actor. The `itemVariants` rows drop `sellPricePt` unless `seesBillPrice(who)`. Other tables are unchanged.
- **Unchanged server paths:** line add / issue copies `v.sellPricePt` on the server (stock.ts, sales.ts, statements.ts). It never needed the client to know the price.

## Screens

The UI uses the same core helpers through `useSession().user`. Columns are removed, never blanked, the same way cost is gated today (`{seeCost && <td>}`).

- **Items list** (`Items.tsx`): without the shelf price, there is no «سعر البيع» header or cells, and no oil "/لتر" suffix. On phone width, the card or row layout must not keep an empty slot.
- **Item card:** the variant table has no price column. The margin % needs `cost.view` AND the shelf price. The QR label preview is rendered without the price. The variant edit form is only for `item.manage`, which sees prices.
- **Labels** (`Labels.tsx`): no price column, no «طباعة السعر على الملصق» toggle, and labels print without a price.
- **Line picker** (`lines.tsx`): the price is shown only when the hit has `sellPricePt`. When it is absent, the picker grid drops that column (adjust the grid template, no empty cell). With the default switches, billers always have it.
- **Direct sale, work order, statement, condition report, prints:** unchanged (bill price).
- **Client types:** `Variant.sellPricePt` and `CatalogHit.sellPricePt` become optional (`apps/client/src/data/types.ts`).
- **Settings:** no code change. The new switch appears under المخزن on its own, built from `PERMISSION_INFO`.

## Permissions

| Key | Default | Section | Label |
|---|---|---|---|
| `price.view` (new) | admin + engineer | المخزن | يشوف سعر البيع في الأصناف والمخزن |
| `item.view` (label only) | admin + engineer | المخزن | يشوف الأصناف والأرصدة |

The smoke switch count goes from 31 to 32 (`e2e/smoke.js`).

## Acceptance checks

1. `PERMISSIONS["price.view"]` is `["admin","engineer"]` and has a `PERMISSION_INFO` entry in section `inventory`. The `item.view` label no longer mentions سعر البيع. `roleDefaults("engineer")` includes `price.view`.
2. `packages/core` vitest covers `seesShelfPrice` and `seesBillPrice`:
   - an engineer with defaults: both true.
   - defaults minus `price.view`: shelf false, bill true.
   - defaults minus `price.view`, `statement.create` and `workOrder.edit`: bill still true (`stock.issue`).
   - defaults minus `price.view`, `statement.create`, `workOrder.edit` and `stock.issue`: both false.
   - an admin with a custom list lacking `price.view`: shelf true (via `item.manage`).
3. Server test: an engineer with `price.view` off gets `GET /items`, `GET /items/:id` and `GET /items/low-stock` with no `sellPricePt` key on any variant. `qtyMilli`, code and name are still present. With `price.view` on, `sellPricePt` is present.
4. Server test: that engineer (billing switches still on) still gets `sellPricePt` from `GET /catalog`. They can add a part line to a work order, and the line has the item's `unitPricePt`. `GET /work-orders/:id` returns line prices.
5. Server test: an engineer without `price.view`, `statement.create`, `workOrder.edit` and `stock.issue` gets no `sellPricePt` from `GET /catalog`. Their `/sync/pull?since=0` `itemVariants` rows have no `sellPricePt` key. An admin's pull still has it.
6. The migration `0011_price_view.sql` is in `_journal.json` and was applied on the demo server. Server test: a user whose saved list has `item.view` but no `price.view` gains `price.view` when the migration SQL runs. A list without `item.view` is unchanged. A `null` list stays `null`.
7. Offline copy: after a no-bill-price user logs in on a PC whose mirror holds prices, no `itemVariants` row in the local mirror has `sellPricePt`. When an admin logs in next on that PC, the mirror again has `sellPricePt` after the pull, because the cursor was reset to 0. Checked with a Playwright script or a client unit check against the demo servers.
8. UI, as `mahmoud` with `price.view` off:
   - the Items list has no price header or cells.
   - the item card variant table has no price column and no margin, and the QR preview has no price.
   - Labels has no price column and no price toggle.
   - no cell shows an empty value, "—" or "NaN" where a price was.
   Desktop and phone screenshots are taken.
9. UI, as `mahmoud` with defaults and as `ahmed`: the Items list, item card and Labels look as before (prices shown).
10. UI, as `mahmoud` with `price.view` off: a work order still shows the picker prices, line prices and totals. A direct sale still shows totals and saves.
11. In Settings > المستخدمين > الصلاحيات, the dialog shows the new switch under المخزن. `e2e/smoke.js` expects 32 switches and passes.
12. `npx vitest run` passes in `apps/server` and `packages/core`. `npx tsc --noEmit -p apps/client` has no new errors.
13. `دليل_الاستخدام.md` explains the switch in Egyptian Arabic in these sections:
    - the engineer description.
    - الأصناف (a price bullet next to the cost bullet).
    - كارت الصنف.
    - ملصقات QR.
    - المستخدمين والصلاحيات.
    - الصلاحيات.
    It states plainly that billing still shows prices to whoever bills. It has a dated line under «آخر التحديثات».
