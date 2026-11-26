# Brand, motion and Visualise iteration: development report (22 Nov 2026)

**Status:** development complete. Nothing was committed or pushed, no installer or EXE was built, no physical printer, scanner or fingerprint tests were run, and the test suite was not run. New tests are prepared but not run. Screenshots and recordings use synthetic environments only (`E:\Glamzone\TestData\ui-audit\…`); `E:\Glamzone\DevelopmentData` was not touched.

Audit material is in `E:\Glamzone\UI-UX-Audit\Brand-Motion-Upgrade\`.

## 1. Brand identity

- **Assets.** The supplied ZIP was extracted to `resources/branding/` (18 files, the only copy). The renderer imports them through the `@brand` alias; the main process uses `?asset`.
- **Packaging.** `package.json`:
  - `build.win.icon` = the ICO;
  - the five files the main process uses are added to `build.files`. The installer was not built; verify in the packaging phase.
- **Window.** The window gets the ICO as its icon; the AppUserModelID is `com.glamzone.salonmanager`; the background is ivory, so the window never flashes white.
- **Tray.** The tray icon (reception mode) now uses the brand app icon instead of a circle drawn in code.
- **Splash.** `renderer/index.html` and `lib/splash.js`. The original logo is shown on ivory and the splash is removed as soon as the first screen is known (at least 0.65 s).
- **Sign-in and setup.** `AuthLayout.jsx` shows the ivory logo at 215 px, with a rule, tagline and ambient lights.
- **Sidebar.** `Brand.jsx` and `AppLayout.jsx`: the original wordmark, collapsible to the G monogram.
- **Receipts.** `services/receipts.js`, `services/branding.js`:
  - monochrome logo, fixed at 44 × 16.19 mm, centred; it replaces the name line;
  - new setting `receipt_show_logo` (default on), with a checkbox in Settings → Receipt printer;
  - the CSP allows `img-src data:`;
  - the print measurement now waits for images to decode;
  - the 72 mm page geometry is unchanged.
- **Recovery-key PDF.** Original logo header (58 mm) and palette colours.
- **Emails.** Palette colours; still no images.
- **Palette.** Tokens remapped to Ivory, Plum, Dusty Rose, White, Taupe and Sage. Serif type is used for branded headings only.

## 2. Visualise (Super Admin only)

- **Permission.** New `P.ANALYTICS_VIEW` (`analytics.view`). It is not in the Admin set and is listed in `FINANCIAL_PERMISSIONS`.
  - The routes `analytics:overview`, `analytics:overviewQuiet` (does not extend the idle timer), `analytics:records` and `analytics:options` all require it.
  - Verified in the app: an Admin calling `analytics.overview` gets **FORBIDDEN**; the menu item is hidden and the route shows Access denied.
- **Service:** `services/analytics.js`. Real records only, on the same bases as Finance & Reports:
  - **KPIs:** revenue, received, outstanding at the end of the period, visits, new and returning customers, average bill, services, retail, inventory value at cost at the end of the period, products sold, attendance rate, overtime.
  - **Sections:** revenue, customers, services, inventory and employees series and rankings.
  - **Comparison:** shown only when a comparison period is chosen, and computed from that period's real records.
  - **Filters:** employee, service, product, product category, customer and payment method. Each widget declares which filters it follows, and the screen says when one does not apply.
  - **Drill-down:** 12 record types (payments, bills, unpaid by age, services, employee services, product movements, customer visits, visits, weekday, attendance days, deliveries, reorder list).
- **Live updates.** `ipc/dataEvents.js` maps each successful changing request to data domains. `ipc/index.js` broadcasts `glamzone:data-changed` (domain names only, no data). The preload exposes `events.onDataChanged`. Visualise refreshes quietly after 1.5 s, with no polling.
- **Screen:** `pages/visualise/*`, plus the chart kit `components/Charts.jsx` (SVG, no new dependency).
  - 6 tabs, 13 KPI tiles with trends, and 28 widgets.
  - 8 chart types: line, area, bar, side-by-side, stacked, ranking, donut, pie.
  - Customize: drag, size, move and hide, saved per owner on this PC; Reset layout.
  - Drill-down drawer.
- **Performance.** A 90-day overview with comparison takes about 0.4 s on the synthetic data. Attendance figures are limited to about a year per request.

## 3. Motion

- **No library added.** CSS (v3 layer at the end of `global.css`) plus `components/Motion.jsx` (count-up, success mark, skeletons).
- **Where it applies:**
  - page transitions with per-section entrances;
  - buttons, icons, cards, tables, inputs, tabs, menu, dialogs (with exit), toasts (with exit) and the drawer;
  - fingerprint scanning, check-in and check-out overlays (`AttendanceContext.jsx`). The scanning state is a display-only state update; matching is not delayed.
  - payment success (`CheckoutPage.jsx`);
  - dashboard count-up.
- **Reduced motion.** Respected everywhere. See `Motion-Guide.md`.
- **Check-out punch result.** Now includes `overtimeMinutes`, derived from the existing attendance service. Nothing new is stored.

## 4. Files

- **New:**
  - `src/main/services/branding.js`, `src/main/services/analytics.js`
  - `src/main/ipc/routes/analytics.js`, `src/main/ipc/dataEvents.js`
  - `src/renderer/src/components/{Brand,Charts,Motion}.jsx`, `src/renderer/src/lib/splash.js`
  - `src/renderer/src/pages/visualise/{VisualisePage,widgets,DrillDrawer}.jsx`, `src/renderer/src/pages/visualise/format.js`
  - `resources/branding/*`
  - `tests/brandMotionPhase.test.mjs` (prepared, not run)
- **Changed:**
  - `package.json`, `electron.vite.config.mjs`
  - `src/main/index.js`, `src/main/reception.js`, `src/main/ipc/index.js`, `src/main/ipc/routes/index.js`
  - `src/main/security/permissions.js`
  - `src/main/services/{receipts,settings,recoveryKeyDoc,emailAuth,fingerprints}.js`
  - `src/preload/index.js`
  - `src/renderer/index.html`, `src/renderer/src/main.jsx`, `src/renderer/src/App.jsx`, `src/renderer/src/navigation.js`
  - `src/renderer/src/layout/AppLayout.jsx`, `src/renderer/src/pages/auth/AuthLayout.jsx`
  - `src/renderer/src/components/{Icon,Modal,Toast}.jsx`, `src/renderer/src/context/AttendanceContext.jsx`
  - `src/renderer/src/pages/{Dashboard,OutstandingPayments}.jsx`, `src/renderer/src/pages/checkout/CheckoutPage.jsx`, `src/renderer/src/pages/settings/ReceiptPrinterSettings.jsx`
  - `src/renderer/src/styles/global.css`
- **No database migration.** The new setting uses the existing settings table with a default.

## 5. Outstanding for the final testing phase

1. **Tests.** Run the full suite, including `brandMotionPhase.test.mjs` and the earlier prepared tests (development phase, email recovery, receipts). Expect some first-run fixes.
2. **Receipt logo on paper.** Print the logo on the SP-90A and check its darkness and width. If it is too grey, switch it off in Settings, or a dithered variant can be made.
3. **Real fingerprint.** Check the scanning, check-in and check-out overlays with a real G2 scan, including the overtime chip on a late check-out.
4. **Installer.** Build it and check the exe and installer icon, the window, taskbar and tray icons, and the packaged `resources/branding` paths.
5. **Salon PC.** Check performance and animation smoothness on the salon PC at its real resolution.
6. **Gmail.** Real delivery of the branded email (from the previous phase; still pending).
7. **Vector logo.** Optional: obtain a vector (SVG or PDF) master of the logo from the designer.
