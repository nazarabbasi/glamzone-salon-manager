# Glamzone Salon Manager — development phase report (functionality + UI/UX redesign)

**Date:** 22 November 2026
**State:** all work is uncommitted on top of `8d1a323` (branch `main`). Nothing was committed or pushed.
**Rollback snapshot of the source taken before this phase:** `E:\Glamzone\Rollback\pre-dev-phase-2026-11-22` (plus `-working.diff` and `-status.txt`).
**Not done, by instruction:** full regression suite, automated UI tests, G2, physical printer and scanner tests, clean-machine install, EXE/installer, commit/push. The production build (`npm run build`) was run after every change and succeeds.

## 1. Requirements completed

| Req. | What | Where |
|---|---|---|
| A | Dashboard outstanding payments kept: all unpaid and partly paid bills, customer and visit, items, Collect payment, void and fully paid bills excluded. Admin still sees no amounts. Labels now use the shared Paid / Partially paid / Unpaid colours. | `pages/OutstandingPayments.jsx`, `lib/status.js` |
| B | Complete customer visit history and returning-customer view (section 6) | `services/customerHistory.js`, `customers:history`, `pages/customers/VisitHistory.jsx`, `CustomerDetailPage.jsx`, `NewVisitPage.jsx` |
| C | Overtime after 9:15 PM (section 7) | `services/attendance.js`, attendance pages, settings |
| D | Email recovery, first-run setup wizard, recovery-key management (section 5) | `services/emailAuth.js`, `security/resetLink.js`, `services/recoveryKeyDoc.js`, `pages/auth/*`, `AccountRecoverySettings.jsx` |
| E | Global barcode scanner kept and reviewed; an inventory crash fixed (section 8) | `ProductDetailPage.jsx` |
| F | 10% employee limit kept; **"No discounts"** option restored | migration 014, `services/users.js`, `discounts.js`, `permissions.js`, `AccountFormModal.jsx` |
| G | Receipt: item prices (owner setting, on by default), discount % across visit + product bills, visit date/time; the 72 mm clipping fix kept (section 9) | `services/receipts.js`, `ReceiptPrinterSettings.jsx` |
| H | Attendance screens reviewed; overtime integrated (calendar, daily, history, monthly, CSV, settings). Fingerprint settings unchanged; no staff enrolled. | attendance pages |
| UI | Complete redesign: design system, every screen, before/after screenshots and audits (section 10) | `styles/global.css`, `E:\Glamzone\UI-UX-Audit` |
| — | Pending item 9 (clock "06:38 am" vs "1:05 pm") fixed: one format, "6:38 AM", everywhere | `context/AttendanceContext.jsx` |

## 2. Requirements that remain incomplete or need external action

| Item | Why it isn't done | Next step |
|---|---|---|
| Real Gmail delivery | Needs your dedicated Gmail account with 2-Step Verification and an App Password. Everything was verified only against a local test mail server. | Final testing: connect the account in Settings → Account recovery → Send test email, then a full reset. |
| Physical SP-90A receipt with item prices | Physical printing is deferred. The earlier physical print (no item prices) was confirmed by you. | Final testing. |
| Physical barcode scanner, G2, clean-machine install, installer | Deferred by instruction. | Final testing / production phase. |
| Running the test suite | Deferred by instruction. Tests were **updated and added** but not executed (section 11). | Final testing. |

## 3. Changed source files (since the start of this phase)

**New**
- `src/main/db/migrations/014_discount_permission_reset_codes.js`
- `src/main/services/customerHistory.js`
- `src/main/services/recoveryKeyDoc.js`
- `src/renderer/src/lib/status.js`
- `src/renderer/src/pages/auth/ForgotPassword.jsx`
- `src/renderer/src/pages/customers/VisitHistory.jsx`
- `src/renderer/src/pages/settings/AccountRecoverySettings.jsx`
- `tests/developmentPhase.test.mjs`

**Modified — main process**
- `src/main/db/migrations/index.js`
- `src/main/ipc/index.js`
- `src/main/ipc/routes/auth.js`
- `src/main/ipc/routes/operations.js`
- `src/main/security/permissions.js`
- `src/main/security/resetLink.js`
- `src/main/services/activity.js`
- `src/main/services/attendance.js`
- `src/main/services/discounts.js`
- `src/main/services/emailAuth.js`
- `src/main/services/mailer.js`
- `src/main/services/receipts.js`
- `src/main/services/settings.js`
- `src/main/services/users.js`
- `src/preload/index.js`

**Modified — screens** (all under `src/renderer/src/`)
- `components/RecoveryKeyPanel.jsx`
- `context/AttendanceContext.jsx`
- `layout/AppLayout.jsx`
- `lib/dates.js`
- `styles/global.css`
- `pages/`:
  - top level: `AccessDenied.jsx`, `Dashboard.jsx`, `OutstandingPayments.jsx`
  - `accounts/`: `AccountFormModal.jsx`, `AccountsPage.jsx`
  - `attendance/`: `DayReport.jsx`, `EmployeeHistory.jsx`, `MonthlyReport.jsx`, `attendanceFormat.js`
  - `auth/`: `AuthLayout.jsx`, `Login.jsx`, `RecoveryKeyScreen.jsx`, `SetupOwner.jsx`
  - `checkout/CheckoutPage.jsx`
  - `customers/CustomerDetailPage.jsx`
  - `finance/BillModal.jsx`
  - `inventory/`: `InventoryPage.jsx`, `ProductDetailPage.jsx`, `StockActionPage.jsx`
  - `sales/SalesPage.jsx`
  - `settings/`: `AttendanceSettings.jsx`, `ReceiptPrinterSettings.jsx`, `SettingsPage.jsx`
  - `visits/`: `NewVisitPage.jsx`, `VisitDetailModal.jsx`, `VisitTable.jsx`

**Modified — tests (prepared, not run)**
- `tests/emailRecovery.test.mjs`
- `tests/financial-privacy.test.mjs`
- `tests/helpers.mjs`
- `tests/receipts.test.mjs`

## 4. Database migrations

**Migration 014** (`discount_permission_reset_codes`) is additive only; no existing data changes.

- `users.discounts_disabled INTEGER NOT NULL DEFAULT 0 CHECK (0, 1)`, plus a trigger refusing it on the owner account. Existing employees keep the standard 10%.
- `password_reset_tokens.code_hash TEXT`: the salted hash of the six-digit code. Older rows stay valid with their old codes until they expire (20 minutes).
- It runs automatically on start, after the app's existing pre-migration backup. It was applied to the synthetic demo database without issues. **Your development database (`E:\Glamzone\DevelopmentData`) was not opened in this phase**; it will migrate on its next start.

Overtime and receipt item prices needed **no** migration: overtime is derived from existing punches and corrections, and the settings live in the existing settings table.

## 5. Authentication and recovery

**First-time setup wizard** (fresh database), four steps:
1. **Connect the dedicated Gmail sending account** (address + Google App Password). It is checked by signing in to Gmail before saving.
2. **Owner details:** full name, username, recovery email, password, confirm password.
3. **Six-digit code** emailed to the recovery email. Only then is the Super Admin created.
4. **Recovery key:** Copy, Save as text file, Save as **branded A4 PDF**, and **Print** (the Windows print dialog, where the owner chooses the printer; never automatic). Storage instructions are shown, and the owner must tick a confirmation before continuing.

The routes re-check that only the key just created can be saved or printed. The key is never stored unencrypted; only its hash is kept.

> **Found and fixed:** before this phase, the setup screen still used the old one-step form while the backend required email verification. A fresh installation **could not be set up**.

**Forgot password** (owner):
- **Request:** the owner enters the recovery email. The reply is the same whether or not the address is registered.
- **The email** is from "Glamzone Salon Manager". It is a branded HTML message plus a plain-text version, and contains:
  - a **glamzone:// reset link** carrying a one-time 256-bit token;
  - a **six-digit code**;
  - the expiry time;
  - security instructions.
- **Rules for the link and code:**
  - either one works, **once**, for **20 minutes**;
  - only hashes are stored, and the code's hash is salted with its token's hash;
  - 5 wrong codes block for 15 minutes and cancel any outstanding reset;
  - at most 3 requests per 15 minutes and 5 emails per hour.
- **After a reset:** every session of the owner ends, and the change is recorded in the Activity Log. The recovery key and the CNIC key are **never** changed by a password reset.
- **The link:** opening it on the salon computer fills in the token, whether Glamzone is started by the link or already open.
- **Staff passwords:** staff still ask the owner, as before.

**Settings → Account recovery:**
- the recovery email, changed only with the current password plus a code sent to the new address (the old address is told);
- the sending account, changed with the current password and checked with Gmail;
- **Send test email**;
- **Create new recovery key**, which re-seals the CNIC protection with the new key and never destroys it;
- a plain-language explanation of how the details are kept safe.

**Architecture and limitations (Electron desktop):**
- **Storage:** the App Password is encrypted with Windows DPAPI (Electron safeStorage) for the Windows user, in the data folder. It is never in the database, backups, logs, the renderer or Git, and it is never shown again.
- **Sending:** emails are sent only by the main process, over TLS to smtp.gmail.com:465.
- **Limitation:** anyone able to sign in to that Windows account could, with technical skill, use the stored App Password to send mail as the salon's Gmail. Mitigations:
  - use a dedicated Gmail account;
  - put a Windows password on the account;
  - revoke the App Password in Google if the laptop is lost.
- **No paid services:** Gmail SMTP with an App Password is free. A dedicated Gmail account with 2-Step Verification is required for App Passwords.

## 6. Customer history

- **New route `customers:history`:** every visit (with the products bought during it) and every separate product purchase, newest first.
- **Each record includes:**
  - date and time, the status, notes, and who recorded it;
  - every service with the employee who performed it;
  - products and quantities;
  - the payment status.
- **Owner only:** item prices, subtotal, discount (amount, %, reason), total, paid, balance, payment methods, and receipts, which can be viewed or reprinted.
- **Admin** sees the history without amounts or receipts; the privacy test is extended to cover this.
- **Profile:** a "Last visit" card, visit count, usual stylist and favourite services, and the balance (owner) or open bills (Admin). The history can be filtered (Everything / Visits / Product purchases / Not fully paid). Each record opens in place; "Open visit record" keeps the existing correction and cancel dialog.
- **New visit:** choosing a customer shows a returning-customer panel with the visit count, usual stylist, a warning about unpaid bills, and the last three visits with services and staff. New visits attach to the existing customer. The existing duplicate-customer warning is unchanged.
- **Nothing is changed or deleted:** the history is read-only.

## 7. Overtime

- **Rule:** normal hours 10:00 AM – 8:30 PM. A check-out **after 9:15 PM** is overtime, counted **from 9:15 PM** (or from the check-in, if later). 9:15 PM exactly is not overtime.
- **Worked examples:** check-outs at 9:30 / 10:00 / 11:00 PM give 15 min / 45 min / 1 h 45 min. A check-out after midnight (before the 4:00 AM day start) belongs to the same working day and counts on: 12:45 AM gives 3 h 30 min.
- **Missing check-outs:** never counted.
- **Duplicates:** duplicate scans were never stored, so they cannot count.
- **Source data:** derived from the effective check-out (punches, or a Super Admin correction). Nothing is stored or changed.
- **Setting:** "Overtime starts after" in Settings → Attendance & reception, default 21:15.
- **Where it shows:**
  - **Daily report:** overtime stat, Overtime column, "next day" check-outs, and an "Overtime only" filter.
  - **Monthly calendar:** a violet dot on overtime days, an Overtime column per employee (hours and days), a monthly total, an "only employees with overtime" filter, and the legend.
  - **Employee history:** Overtime column, total, and an All / Overtime / No overtime filter.
  - **CSV:** both CSVs gain overtime columns.
- **Admin:** only the existing Today view, which is unchanged. The reports stay Super Admin-only.

## 8. Inventory and barcode

- **Reviewed:** the global scanner workflows are unchanged, and the scanner setting text was updated.
- **Fixed:** the **Product details page crashed (blank screen)** because of a hook-order mistake from the previous phase. It was found by the screenshot audit.
- **Product table:** one line per product, with a single Stock column ("17 tubes · 15 sealed · 2 in use") and actions side by side.
- **Permissions:** employee permissions are unchanged. Receive and the everyday actions are allowed; product settings and costs stay owner-only.

## 9. Payments and receipts

- **Receipt content:**
  - the visit date/time (shown when different from the payment time);
  - the price of each service and product (owner setting "Print the price of each service and product", on by default), with unit prices for products;
  - the discount percentage, now also when a visit's services and products are on two bills with the same %.
- **Never printed:** costs.
- **Clipping fix kept:** 72 mm page.
- **Admin windows** still never receive any amount: receipts are built and printed in the main process.
- **One status set** across Checkout, Outstanding, Bill details and History: Paid / Partially paid / Unpaid.

## 10. UI/UX redesign

- **Design system "Atelier":** `E:\Glamzone\UI-UX-Audit\Design-System.md`.
- **Visual audit:**
  - before: `Visual-Audit-Before.md` (8 functional and 14 global findings, plus screen-by-screen notes);
  - after: `Visual-Audit-After.md` (every finding resolved or explained, plus remaining limitations).
- **Screenshots** (synthetic data; full resolution, 1440 px wide, full height):

  | Set | Location | ZIP |
  |---|---|---|
  | Before | `UI-UX-Audit\Before\` (80 of 89; the gaps are screens that did not exist) | `Glamzone-UI-Before.zip` |
  | After | `UI-UX-Audit\After\` (90 of 90) | `Glamzone-UI-After.zip` |

- **Screenshot index:** `Before\INDEX.md`, `After\INDEX.md`, and the side-by-side catalogue `BEFORE-AFTER.md`.
- **Reports ZIP:** `Glamzone-UI-Audit-Reports.zip`.
- **Tooling (development only, reproducible):** `E:\Glamzone\Temp\ui-audit` (`build-env.mjs`, `capture.mjs`, a local test mail server). Demo data lives in `E:\Glamzone\TestData\ui-audit`.

## 11. Tests prepared (not executed — for the final testing phase)

- **New `tests/developmentPhase.test.mjs`:**
  - your overtime table, after-midnight check-outs, and the setting;
  - "No discounts";
  - customer history for the owner (amounts, %, methods, receipts) and Admin (no amounts);
  - link + six-digit reset, each usable once;
  - recovery-key documents only for the current key.
- **Updated:**
  - `helpers.mjs` (six-digit codes, link tokens);
  - `emailRecovery.test.mjs` (token links, salted code hash, HTML email);
  - `receipts.test.mjs` (prices off/on);
  - `financial-privacy.test.mjs` (`customers:history`).
- **Expect some first-run failures in final testing,** in tests written for the earlier behaviour that I may not have found. Most likely: email codes and receipts.

## 12. Remaining external dependencies

- **Gmail:** a dedicated Gmail account with 2-Step Verification and an App Password.
- **HID DigitalPersona Device Client** 5.2.0.50 and the 4500 driver, installed by the salon. A written licence confirmation from HID is still open.
- **SP-90A / POS-80-Series** driver on the salon PC.
- **A USB barcode scanner** in keyboard mode, sending Enter after each code.

## 13. Deferred to final testing and production

1. Full regression suite: 355 previous tests plus the new and updated tests. Fix any failures.
2. Automated UI checks (the 41-check script from the bug-fix phase), adapted to the redesign.
3. Real Gmail:
   - test email;
   - setup verification on a **fresh** database;
   - reset by link and by code;
   - email change;
   - spam-folder check.
4. Physical SP-90A: a normal receipt with item prices and the 10% discount; long receipts; cut position.
5. Physical barcode scanner on every screen, including sign-in.
6. G2 fingerprint validation; overnight display-off test.
7. The fresh development-database reset (only with your approval), then a walk-through of the setup wizard.
8. A clean-machine install of the installer; app icon and publisher name; final version number.
9. A check on the salon laptop at its real resolution and 4 GB RAM.
