# Phase H: phone redesign (Android first)

## Goal

Make the phone layout a touch-first app, not the desktop squeezed. It covers the Capacitor Android and iPhone app and the installable web app. Both are the same client at a width of 760px or less.

- Same identity (DESIGN.md Paper theme), same logic, same actions.
- Liquid-glass feel only on floating chrome: top bar, bottom tab bar, bottom sheets and the floating action. Every glass surface has a solid fallback.
- Touch targets of 48px, the main action in thumb reach, smooth motion that respects reduced motion and reduced transparency.
- Desktop and tablet (wider than 760px) look exactly as now.

## Where this phase starts (checked 2026-12-07, HEAD de432c5)

- `apps/client/src/phone/` and `DESIGN-PHONE.md` do not exist. `main.tsx` imports only `./app.css` and `./print/print.css`.
- `index.html` already sets `viewport-fit=cover`, so `env(safe-area-inset-*)` works.
- The phone layout lives in `apps/client/src/app.css`:
  - 401-411: one column, rail hidden
  - 504-670: app bar, sub-tabs, black bottom tab bar, floating yellow action, tables as cards, dialogs as bottom sheets, toasts above the tab bar, full-screen search
  - 694, 746, 798, 822, 936, 993, 1053, 1063, 1116: screen-specific rules
- The shell markup for tab bar, sub-tabs and app bar is in `shell/Shell.tsx`. `sections.ts` is the single source for nav.
- No `backdrop-filter`, `@supports` or `prefers-reduced-transparency` exists anywhere.
- These touch targets are below 48px on the phone:
  - 44px: `.btn`, `.search-trigger`, `.sync`, `.user-btn`
  - 40px: `.search-tools .icon-btn`, `.settings__nav button`
- `print/print.css:175` has its own `@media (max-width: 760px)` rule. A4 printing has a content width under 760px, so bare `(max-width: 760px)` rules also hit print.
- Shared screen files:
  - `lines.tsx` is used by WorkOrder, Statement and DirectSale.
  - `StaffEntry.tsx` (helpers, not a route) is used by CashDrawer, Employees, Partners, Salaries, Settings, ShopCosts and Staff.
  - `Reports.tsx` and `Items.tsx` export helpers to Counts, CountDetail, Salaries, Staff and Suppliers.
  - `SearchTools.tsx` and `common.tsx` are used by screens in both screen units.
- Baselines taken before any change:
  - desktop `.wf/gauntlet/ours/H0-desk-{home,reception,wo,items,cash,reports,staff,settings}.png`
  - phone `.wf/gauntlet/phone/H0-{home,reception,wo,items,cash,reports,staff,settings}.png`

## Assumptions (owner, please correct)

1. **Phone rules use `@media screen and (max-width: 760px)`**, not the bare query. This keeps a print from a phone (or an A4 print, whose page is narrower than 760px) unchanged. It is still "inside a 760px media query", as the brief asks.
2. **Square corners stay**, also on glass and sheets. DESIGN.md's One Cut Rule wins over the rounded "liquid glass" look. Sheets get a grab handle and the 45° cut stays the only shape gesture. If you want rounded sheet tops on the phone, say so. It is a one-line change.
3. **The tab bar stays Brand Black.** Its glass is black at 85% or more opacity with a blur behind it, so the yellow active block and white labels keep their contrast. The top bar is paper (or charcoal in dark) glass. Text on glass must still pass AA, measured against the worst content that can scroll under it.
4. **Long lists never blur.** Cards and table rows stay solid, because low-end Android WebViews stutter on scrolling blur. Blur sits only on the fixed bars, the sheet head and the floating action backdrop.
5. **The bottom-sheet body is solid paper.** Forms are read there, so only the sheet edge and handle carry the glass feel. The backdrop is the existing scrim with no blur.
6. **Gestures only add, never replace.** No swipe-only actions. Every action keeps a visible button.
   - The Android back button already closes sheets (`native.ts`).
   - Swipe-down-to-close on sheets is out of scope, because it needs JS gesture code in `packages/ui`.
7. **The existing phone layout is the starting point**, not thrown away. The new files override `app.css` from later in the cascade. The old phone rules in `app.css` stay unless one blocks a phone design. Deleting such a rule is the foundation unit's call, and it must keep desktop identical.
8. **Tablet (761-1100px) is untouched**, including the Android app on a tablet.
9. **`StaffEntry.tsx` stays out of scope.** It is unrouted and its dialogs come through the shared `Dialog` sheet. Print routes and the public status page `/s/:token` keep their current look.
10. **The app gets the new layout through the normal update.** There is no native change and no new Capacitor plugin. The Android and iPhone apps pick it up through the existing OTA update (`@capgo`), and the web app on its next load.

## Data and API changes

None. No server, schema, migration, sync or API change. No vitest is needed, but `npm test` must still pass.

## Permissions

None new. `packages/core/src/permissions.ts` and the switch count in `e2e/smoke.js` stay unchanged. Every button keeps its current permission check.

## Units and screens

1. **foundation** (first). It owns:
   - `DESIGN-PHONE.md`: tokens, components, interaction and accessibility rules, and a brief per screen for the two screen units
   - `phone/index.css`, imported once from `main.tsx` after `app.css` and `print.css`. It `@import`s `foundation.css`, `reception.css` and `backoffice.css`, and foundation creates the last two as stub files.
   - `phone/foundation.css`: tokens and the shell
     - glass top bar and tab bar
     - floating action
     - bottom sheets (dialogs and popovers) with a handle and safe area
     - toasts, sub-tabs, segmented filters, inputs and buttons at 48px
     - list cards, empty and loading states
     - press feedback, page transition
   - The shared files `Shell.tsx`, `common.tsx`, `SearchTools.tsx`, `main.tsx` and `app.css`, plus `packages/ui` css only if unavoidable.
   - A touch-target checker script, `.wf/gauntlet/touch.js`.
2. **reception** (after foundation, in parallel with backoffice). Screens:
   - `/` Home, `/board`, `/reception`, `/intake`
   - `/work-orders/:id`, `/condition/:id`
   - `/direct-sale`, `/statements`, `/statements/new`, `/statements/:id`
   - `/customers`, `/customers/:id`, `/cars/:id`, `/alerts`
3. **backoffice** (after foundation, in parallel with reception). Screens:
   - stock: `/items`, `/items/:id`, `/labels`, `/stock-counts`, `/stock-counts/:id`, `/suppliers`
   - money: `/cash`, `/shop-costs`, `/reports`, `/finance/daily`, `/finance/income`, `/partners`
   - staff: `/staff`, `/staff/salaries`, `/staff/performance`, `/staff/money`, `/staff/attendance`
   - admin: `/users`, `/settings`, `/activity`
   - sign-in: `/login`, `/change-password`
4. **guide** (last). Updates «تطبيق الموبايل» in `دليل_الاستخدام.md` from the real diff and adds the «آخر التحديثات» line.

None of the units is risky. They touch no money, stock quantities, sync or schema. CountDetail and CashDrawer change layout only.

## Acceptance checks

1. `cd apps/client && npx tsc --noEmit --noUnusedLocals -p tsconfig.json` passes.
2. `npm test` at the repo root passes, with the same counts as before the phase.
3. Every top-level block in `apps/client/src/phone/*.css` is one of two things:
   - `@media screen and (max-width: 760px) { ... }`
   - `@import` (only in `index.css`)

   A node check that reads the files and lists any other top-level rule prints nothing. Nested `@supports` and `@media (prefers-*)` blocks sit inside the 760px block.
4. `main.tsx` imports `./phone/index.css` exactly once, after `./print/print.css`.
5. Desktop shots of the same 8 routes at 1440x900 (`desk-H-*`) match the `H0-desk-*` baselines. Only live data (times, counts) may differ. JSX changes render nothing new above 760px.
6. Phone shots (`PHONE=1`, 412x915) of every route in scope print `no sideways scroll`.
7. `touch.js` on the phone, over the routes of checks 5 and 6, reports no visible button, link, input, select, tab, tab-bar item or icon button smaller than 48x48 px. Inline text links inside a paragraph are not counted.
8. Glass:
   - The top bar, tab bar and sheet head have `backdrop-filter` (and `-webkit-backdrop-filter`) on the phone.
   - Under `@supports not (backdrop-filter: blur(1px))`, and with `prefers-reduced-transparency: reduce` emulated (CDP `Emulation.setEmulatedMedia`), their computed `backdrop-filter` is `none` and their background is opaque.
   - No `.table`, `tr`, list card or scrolling container has a `backdrop-filter`.
9. With `reducedMotion: 'reduce'`, sheets, page transitions and press feedback have no animation or transform transition.
10. Contrast stays at AA (4.5:1 text, 3:1 icons and control edges) on glass in light and dark. This covers tab bar labels, top bar title and icons, and the sheet head, checked against white and black content under them. Shots exist for `home`, `wo` and `cash` in light and dark.
11. Safe areas:
    - The top bar clears `env(safe-area-inset-top)`.
    - The tab bar, the sheet foot and the floating action clear `env(safe-area-inset-bottom)`.
    - The page's last row is never hidden behind the tab bar or the floating action.
12. Every action that exists today is still reachable on the phone in one or two taps from where it was, checked per screen against the H0 phone shots. One yellow primary per screen. Focus rings show on keyboard focus.
13. The Arabic guide describes the new phone layout and has a line under «آخر التحديثات».
