# Glamzone Salon Manager 1.0.0: final release report

**Date:** 23 November 2026, updated 26 November 2026 (final modifications)
**Release:** Glamzone Salon Manager **1.0.0**
**Installer:** `E:\Glamzone\Builds\dist\Glamzone Salon Manager Setup 1.0.0.exe` (174.7 MB, Windows x64, per-user, unsigned; rebuilt 26 Nov 2026 with the final modifications). Copy for handover: `C:\Users\Nazar\Desktop\Glamzone Salon Manager 1.0.0 Installer\` (identical SHA-256)
**SHA-256:** `331E85962D91877FA84A32C3A6AAA4B2F71CF9C3D0462E071A75A0CA1BD3D0CC`

## 1. Summary

| Area | Status |
|---|---|
| Final fix 1: customer phone privacy | ✅ Implemented and verified (tests, built app, installed app) |
| Final fix 2: service price list | ✅ Implemented and verified |
| Final modification 1: Dashboard "My day" (own collections by method, own visits, live) | ✅ Implemented and verified (change log #21) |
| Final modification 2: employee discount limit, default 15%, owner setting | ✅ Implemented and verified (change log #22); schema 15 |
| Final modification 3: adding a service after full payment | Reproduced with the current code: no defect found (front desk is refused; the owner's correction re-opens the bill as part-paid, the extra amount is collected and reported). Not changed |
| Automated tests | ✅ **415 / 415** passed: the 399 of 23 Nov plus 16 tests for the final modifications (`finalModifications.test.mjs`) |
| Built-app regression | ✅ 90/90 screens without errors; role sweep 48/48; account menu 79/79; final-fix screens 23/23 |
| Cleanup | ✅ Disposable test-run copies removed; demo databases untouched |
| Git commit | ✅ `75410a721b7abe62804fb51b0e29739d0bdfd4fe` on `main`, plus a documentation commit (section 5) |
| **Git push** | ⏳ **Not possible yet: the repository has no remote configured.** Needs the remote URL from the owner. |
| Installer 1.0.0 | ✅ Built; packaged smoke test 29/29; silent install, upgrade from 0.1.0, run and uninstall verified |
| Hardware, real Gmail expiry/session tests, clean PC | ⏳ Manual (section 8) |

## 2. The two final changes

### 2.1 Customer phone privacy

- **Rule:** only the Super Admin (new permission `customers.phone`) receives customers' full phone numbers. Admin sees names, last-visit dates, visit history and everything needed for their work, with phone numbers shown as `••••••••67` (last two digits, to tell same-name customers apart).
- **Where it is enforced:** in the main process. The IPC router (`src/main/security/customerPrivacy.js`) masks every customer phone in every response, error details included, for accounts without the permission. So the screens, the developer tools, the app state and direct IPC calls all receive the same masked data; nothing is hidden with CSS. Staff, account, attendance and settings channels are exempt, because their phone fields are employees' or the salon's own numbers.
- **Search (final adjustment, owner decision 23 Nov 2026):** both roles search by name **or phone digits**, full or partial, with or without spaces, hyphens, brackets, `+92`, `0092` or a leading `0`. At least 3 digits make a phone search. Matching runs in the main process; Admin results come back with the number masked, so two customers with the same name are told apart without revealing either number. Finding a customer by number gives no further access: the profile, history and edit form stay masked.
- **Known limitation of partial search:** an Admin who deliberately tries digit after digit (for example "0300 1", "0300 12", …) and watches which customer still matches could reconstruct a number over many searches. They never receive it from Glamzone, but they could work it out. Accepted with the owner's request for partial search. If this ever matters, Admin phone search can be limited to complete numbers.
- **Editing:** the Admin edit form shows the phone box empty ("Hidden (••••••••67) — type a new number to replace it"). Left empty, the stored number is kept; a newly typed number replaces it.
- **Unchanged:** stored records, CNIC encryption, the duplicate-customer warning (it shows the name; the number stays masked), and all other permissions.
- **Covered everywhere an Admin can reach:** customer list, profile, history, search, New Visit picker, visits, Dashboard, Collect Payment and outstanding list, retail sales. Reports, exports, Visualise and the Activity Log are owner-only. Receipts never printed customer phones.
- **Found during testing and closed:** a duplicate-customer refusal carried the matching customer's number in its error details.

### 2.2 Service price list

- **What:** Services → **Price list** tab, for Super Admin and Admin. Every active service in an active category, with category, duration and current price, plus search and a category filter. Admin opens on it; the owner opens on "Manage services" as before.
- **Same prices as billing:** it reads `services.price_minor`, the value every new visit is billed at. Tests compare the list with the owner's configuration and with actual bill lines, including after a price change.
- **Read-only:** Admin still cannot create or edit services, and sees no other money. Bills, visits, payments, reports and the Dashboard amounts stay hidden. The financial-privacy test allows exactly this one field on this one route.
- **Variants:** Glamzone has one price per service (no variants), so one price is shown per service.

## 3. Testing

| Run | Result | Evidence (`E:\Glamzone\TestData\final-run\`) |
|---|---|---|
| Full suite, release 1.0.0 (with the final modifications) | **415 / 415** | `run11-tasks12.log` (earlier: 399/399, `run10-adminphone.log`) |
| Final modifications on the built app | 19 / 19 | `tasks12-ui.mjs`; screenshots in `TestData/final-run/tasks12-screens` |
| Installed 1.0.0 (silent install to a test folder, final modifications) | 9 / 9, then uninstalled cleanly | `installed-tasks12.mjs` |
| New: `finalFixes.test.mjs` (8 tests) | Pass | Both roles; direct IPC attempts (search by number in 5 formats, duplicate check, duplicate error, owner-only routes); Admin edits keep or replace the number; price list equals configuration and billing; read-only |
| `financial-privacy.test.mjs` (extended) | Pass | Every Admin-reachable route is called; none returns the customer's number in any format, and none returns money except the documented checkout amount and the price list |
| Built app, final fixes (real UI, synthetic data copy) | 23 / 23 | `final-fixes-ui.json`. No full number anywhere in Admin's page HTML (8 screens) or in any API response to the window; owner sees numbers; price list matches |
| Built app regression | 90/90 screens, 48/48 role routes, 79/79 menu checks | `e2e-Release\`, `regression-final.log` |
| Packaged 1.0.0 (`win-unpacked`) | 30 / 30 (rebuilt installer, including Admin phone search) | `release-check.json`. Version 1.0.0; first-run setup and Gmail step; fresh database at schema 15 with no accounts (no demo data bundled); branding and splash; receipt preview; scanner; fingerprint matcher ready; backup and verify; phone privacy and price list |
| Installer | Pass | Silent install of 0.1.0 → upgrade to 1.0.0 → installed copy run → uninstall: program, shortcuts and uninstall entry removed; data kept |

Earlier phases (security, Visualise oracle, crash safety, performance, migrations) are reported in `docs/final-testing/FINAL-TEST-REPORT.md`; every change made during testing is in `docs/final-testing/CHANGE-LOG.md` (entries 1–19).

**Live Gmail test (real account):** account connection, verification code, test email, reset by six-digit code, old password refused and code reuse refused all **passed**. Emails arrive instantly, in **Spam** until marked "Not spam". The reset button was removed (Gmail disables `glamzone://` links); the email now carries the code only. **Not performed live:** the 20-minute expiry and the ending of other sessions after a reset. Both are covered by automated tests.

## 4. Cleanup

**Removed** (all disposable copies of synthetic data made for single test runs, or debug scripts; about 290 MB):
- 17 throwaway test-run data folders under `TestData\final-run` (16 `*-env` folders and `install-test`); the folders made by the 1.0.0 checks were removed afterwards too;
- 3 intermediate screenshot runs (`e2e-FloatFix`, `-2`, `-3`; their logs kept);
- the Java runtime's leftover performance folder in `TestData\tmp`;
- two debug scripts in `Temp\final-e2e`.

**Kept:**
- all source, tests, migrations, documentation, branding and installer resources;
- every log and result file;
- the earlier installers (`Builds\dist\...0.1.0.exe`, `Builds\dist-before-2026-11-22`), which can be deleted at your discretion;
- `TestData\gmail-live`, the live Gmail test copy, which contains the test Gmail App Password, encrypted by Windows. Delete it when you no longer need it.

**Demo databases: untouched, verified by checksum before and after, and opening correctly:**

| Database | Contents | Integrity check |
|---|---|---|
| `E:\Glamzone\TestData\ui-audit\golden\data\glamzone.db` | 8 customers | ok |
| `E:\Glamzone\TestData\ui-audit\visualise\data\glamzone.db` | 20 customers, 4 months of activity | ok |
| `E:\Glamzone\DevelopmentData` | empty | ok (the database file is unchanged; only its shared-memory side file, `glamzone.db-shm`, got a new timestamp from the read-only integrity check) |

All tests and checks used copies.

## 5. Git

| Item | Value |
|---|---|
| Branch | `main` |
| Release commit | `75410a721b7abe62804fb51b0e29739d0bdfd4fe`: "Glamzone Salon Manager 1.0.0: final fixes, testing and release preparation" (187 files: source, tests, docs, branding assets, the matcher's Java source) |
| Documentation commit | The handover documents written after the build (this report, `CLIENT-HARDWARE-CHECKLIST.md`, `QUICK-START-GUIDE.md`, `FRONT-DESK-GUIDE.md`, guide updates) |
| Push | **Not done: no remote is configured** (`git remote -v` is empty). Nothing was force-pushed or overwritten. |
| Checked before committing | No databases, backups, `.env` files, keys, mail settings, CNIC keys, recovery keys, App Passwords, real customer data or the owner's real email addresses. `.gitignore` excludes `*.db`, backups, `.env*`, keys, `node_modules`, `out/` and the built matcher runtime. |
| Intentionally excluded | Everything outside `E:\Glamzone\Project` (TestData, DevelopmentData, Builds, Temp, UI-UX-Audit), build outputs, and the matcher runtime (rebuilt by `npm run biometrics:setup`) |

**To push:** create an empty private repository (for example on GitHub), then run `git remote add origin <url>` and `git push -u origin main`, or give me the URL and I will do it.

## 6. Installer verification

| Check | Result |
|---|---|
| Name and version | "Glamzone Salon Manager", product and file version 1.0.0; the app reports 1.0.0 |
| Branding and icons | Glamzone G program icon; logo, wordmark and splash load; no broken images |
| Database initialisation | Fresh install creates the database at schema 15, with integrity ok and no accounts |
| Fresh Super Admin setup and Gmail | First-run setup opens with the Gmail sending-account step. A full fresh registration needs real Gmail: done live on the development build; to repeat on the client PC (`INSTALLATION-GUIDE.md` §3) |
| Password recovery | Code-only reset email; tested live (section 3) and automatically |
| Phone privacy and price list | Verified in the packaged app |
| Receipt printing | Printer list and 72 mm receipt preview with logo work; **physical printing pending** |
| Barcode scanner | Scanner support active; **physical scanner pending** |
| DigitalPersona | The matcher is bundled and ready, using the open-source DigitalPersona JavaScript libraries (MIT). **HID software is not bundled.** |
| Backup and recovery | Backup made and verified in the packaged app |
| No development configuration or secrets | Test hooks are ignored by the installed app; the archive (546 entries) has no databases, tests, documents, mail settings or keys |
| No demo database | Confirmed: a fresh install starts empty |
| Code signing | **Not signed** (no certificate). Windows SmartScreen shows "More info → Run anyway" once. |

## 7. Client computer

See `docs/final-testing/CLIENT-HARDWARE-CHECKLIST.md`.

**The computer:**
- Windows 11 (or 10), 64-bit x64;
- 8 GB RAM recommended (4 GB minimum);
- an SSD with 10 GB free;
- 4 USB ports, or a powered hub;
- a 1920×1080 screen;
- a Windows user with a password.

**Software and drivers:**
- **Glamzone:** no administrator rights needed. Administrator rights are needed only for the HID software and possibly the printer driver.
- **Receipt printer:** Hoin POS-80-Series driver, from Hoin or the printer's CD.
- **Barcode scanner:** no driver (it works as a keyboard).
- **Fingerprint reader:** the HID DigitalPersona 4500 Non-WBF driver 4.1.1.221, plus the **HID Authentication Device Client 5.2.0.50**. The salon must download both from HID and accept HID's licence; Glamzone does not bundle them.
- **No other runtimes** are needed.

## 8. Remaining external dependencies, licensing and manual items

| # | Item | Owner action |
|---|---|---|
| 1 | **Git push** | Provide a remote URL (section 5) |
| 2 | **HID written confirmation** that the Device Client may be used free with the purchased 4500 for single-site staff attendance | Email HID or the reseller; questions in `SECURITY-AND-LICENSING-REPORT.md` §4.1 |
| 3 | **G2 fingerprint validation** (2 volunteers, 44 scans), then real check-in/out | Blocked until the Step 0 tool is located or its rebuild is approved; procedures F1–F12 |
| 4 | SP-90A printing with logo and prices, slant checks | `HARDWARE-TEST-PROCEDURES.md` P1–P18, S1–S6 |
| 5 | Physical barcode scanner on every screen | B1–B24 |
| 6 | Clean Windows 11 PC: install, fresh Super Admin registration with real Gmail, USB backup, restore on another PC | `INSTALLATION-GUIDE.md`, `BACKUP-AND-RECOVERY-GUIDE.md` §5 |
| 7 | Live Gmail: 20-minute expiry and session ending | Optional (automated tests pass) |
| 8 | Recovery key printed on paper | At setup |
| 9 | Employees' fingerprint consent before enrolment | At enrolment |
| 10 | Code-signing certificate | Optional (paid); without it SmartScreen asks once |

## 9. Handover package

| # | Item | Location |
|---|---|---|
| 1 | Production installer | `E:\Glamzone\Builds\dist\Glamzone Salon Manager Setup 1.0.0.exe` |
| 2 | Installation guide | `docs/final-testing/INSTALLATION-GUIDE.md` |
| 3 | Client hardware and driver checklist | `docs/final-testing/CLIENT-HARDWARE-CHECKLIST.md` |
| 4 | Quick-start guide | `docs/final-testing/QUICK-START-GUIDE.md` |
| 5 | Super Admin guide | `docs/final-testing/SALON-ADMIN-USER-GUIDE.md` |
| 6 | Admin / employee guide | `docs/final-testing/FRONT-DESK-GUIDE.md` |
| 7 | Backup and recovery instructions | `docs/final-testing/BACKUP-AND-RECOVERY-GUIDE.md` |
| 8 | Final test results | This report §3; `docs/final-testing/TEST-RESULTS.md`, `FINAL-TEST-REPORT.md`, `CHANGE-LOG.md` |
| 9 | Git commit and push details | This report §5 |
| 10 | External dependencies and licensing | This report §8; `docs/final-testing/SECURITY-AND-LICENSING-REPORT.md`; `THIRD-PARTY-NOTICES.md` |
| — | Hardware test procedures and compatibility | `docs/final-testing/HARDWARE-TEST-PROCEDURES.md`, `HARDWARE-COMPATIBILITY-REPORT.md` |
| — | Production-readiness checklist | `docs/final-testing/PRODUCTION-READINESS-CHECKLIST.md` |
