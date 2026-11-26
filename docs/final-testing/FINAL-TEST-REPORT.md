# Final test report: Glamzone Salon Manager 0.1.0

**Date:** 22 November 2026.
**Code under test:** `E:\Glamzone\Project` (uncommitted, as instructed).
**Installer:** `E:\Glamzone\Builds\dist\Glamzone Salon Manager Setup 0.1.0.exe`, SHA-256 `e91a137b7015cc95dd7d3c5ceb9d25ecf6d2b5e8bf2a037462139daf19d8f63f`.

**Test data:** only temporary or synthetic databases (`E:\Glamzone\TestData\…`). `E:\Glamzone\DevelopmentData` (the salon's records) was **not** opened, changed or populated, and `%APPDATA%\Glamzone Salon Manager` received no data.

## 1. Verdict

**The software passes every automated, end-to-end, security, performance and packaging check that can be run without the salon's hardware and accounts.** Four defects were found and fixed along the way.

**It is not yet cleared for production.** These items need you, and none of them has been performed:
1. **Real Gmail delivery:** verification and reset emails sent from the salon's Gmail account.
2. **SP-90A receipts:** printed with the logo and item prices, plus the slant investigation.
3. **Real barcode scanner:** on every screen.
4. **G2 fingerprint validation:** 2 new volunteers, 44 scans. **Currently blocked:** the Step 0 tool is not on this PC.
5. **Real check-in and check-out animations:** with the reader.
6. **HID's written confirmation** of the Device Client terms.
7. **Clean Windows 11 PC:** installation, fresh Super Admin registration with real Gmail, and recovery.

Full list: section 6 and `PRODUCTION-READINESS-CHECKLIST.md`.

## 2. Phase 1: automated testing

### 2.1 Test suite

| Run | Result | Notes |
|---|---|---|
| First run (the full existing suite, including the 4 test files prepared earlier and never run) | 367 / 372 passed, **5 failed** | See 2.2 |
| After fixes, plus the new tests | 385 / 385 | |
| **Final run** on the final code | **385 / 385 passed, 0 failed, 0 skipped** (62 groups, 105 s) | Every test by name: `TEST-RESULTS.md` |

### 2.2 The five first-run failures

| Test | Cause | Fix |
|---|---|---|
| `bugfixPhase`: long test receipt | **Real defect in the sample data:** the long test receipt paid Rs 320 more than its total, so the BALANCE DUE line never printed | Sample corrected (change log #1) |
| `developmentPhase`: recovery-key documents | Test-ordering: the earlier password-reset test correctly ends every owner session | Test signs in again (#2) |
| `emailRecovery` (3 tests) | The tests still expected the old 10-character codes; the app now uses six-digit codes (development phase) | Tests updated (#3); no application change |

### 2.3 Tests added in this phase

| File | Tests | What it proves |
|---|---|---|
| `tests/visualiseOracle.test.mjs` + `tests/analyticsOracle.mjs` | 8 | **Every Visualise figure equals the records.** An independent recomputation from the tables covers the 13 KPI tiles and the data behind all 28 widgets. It runs over 6 periods (today to 6 months, day/week/month grouping) × 27 filter combinations, with a dated test salon containing cancelled visits, voided receipts, late payments, part payments, discounts, products, retail sales, supplies, deliveries, visits at 23:30 and 00:30 (day boundary), late arrivals and overtime. It also checks that drill-downs add up to their segments, that comparison periods equal that period's own figures, that attendance matches the Attendance module, and that Visualise agrees with Finance & Reports. A mutation check showed it catches 13 of 13 deliberate errors. |
| `tests/finalPhase.test.mjs` | 5 | All 141 protected routes refuse a signed-out window; the public routes are reviewed; the upgrade from each of the 13 earlier schema versions equals a fresh install and passes the integrity and foreign-key checks; a crash in the middle of writes leaves only whole transactions; the App Password never reaches the database, a backup or the installer. |

The same oracle was also run against a copy of the large synthetic Visualise dataset (166 bills, 127 visits, 364 punches over 4 months):
- **216** overview runs (6 periods × 36 filter sets);
- **183** drill-down, attendance and comparison runs.

All match after fixes 4–6.

### 2.4 End-to-end UI tests (built app, synthetic data, real keyboard and mouse events over CDP)

| Run | Result |
|---|---|
| All 90 screens of the audit inventory (signed out, Admin, Super Admin) | **90 / 90** reached, **0 console errors** (`TestData\final-run\e2e-Final\`) |
| Flow checks: simulated scanner bursts on every screen, product types, stock actions, Admin discount limits, split and part payments, outstanding list, Activity Log, receipts printed to PDF at exactly 72 mm | **41 / 41** (`e2e-flows.log`) |
| Role sweep: every route opened by address as Admin and as Super Admin | **48 / 48**: Admin refused on all 10 owner-only pages, no amounts shown to Admin, no errors (`role-sweep.json`) |
| Window crash recovery (`Page.crash`) | Pass: the window came back at the sign-in screen, signed out (`crash-check.log`) |

### 2.5 Coverage against the brief

| Brief item | Covered by |
|---|---|
| Every feature for Super Admin and Admin | Route-by-route permission tests (Admin and Super Admin on every route), financial-privacy scan of every Admin route, UI role sweep, 90-screen run |
| Migrations and database integrity | `schema.test.mjs` (triggers, constraints, legacy upgrades 002/005, pre-upgrade backup), `finalPhase` (every version → latest) |
| All 28 Visualise charts: calculations, filters, comparisons, drill-down | `visualiseOracle` + oracle runs on the large dataset |
| Customer history, payments, inventory, discounts, attendance, overtime, reporting, backups | `developmentPhase`, `payments`, `inventory`, `containers`, `costing`, `discounts`, `attendance`, `reports`, `backups`, `visitProducts`, `corrections`, `expenses` |
| Fresh-install setup and email recovery | `emailRecovery.test.mjs`, including a real SMTP exchange with a local server. **Real Gmail: pending.** |

## 3. Phase 2: security and reliability

See `SECURITY-AND-LICENSING-REPORT.md`. **No security defect was found.** One reliability defect was fixed: a crashed window used to stay blank. HID: written confirmation required (§4.1 of that report).

## 4. Phase 3: hardware

**Procedures prepared** (`HARDWARE-TEST-PROCEDURES.md`); **nothing performed** in this phase. Status per device: `HARDWARE-COMPATIBILITY-REPORT.md`. The 1–3° slant is almost certainly mechanical (paper feeding at an angle); the procedure includes the checks and a ruler measurement.

## 5. Phase 4: performance and installer

### 5.1 Performance

Development PC: i5-8350U, 8 GB, UHD 620, 1920×1080. Data: large synthetic dataset.

| Measure | Result |
|---|---|
| Start to sign-in screen | 1.1 s |
| Sign-in to dashboard | 0.3 s |
| Page ready after navigation | 68–99 ms for every page; Visualise 405 ms |
| Visualise: 30 days / 90 days with comparison / 12 months | 79 / 366 / 689 ms |
| Finance report (month), customer search, Activity Log | ≤ 6 ms |
| Memory (all processes) | 456 MB at sign-in; about 595–710 MB in use |
| Soak: 10 rounds through 14 pages | No leak: JS heap levels off at 5.5 MB, page elements and listeners constant, total memory flat |
| Animation | 58–61 fps during page changes, chart growth and ambient motion; longest frame 50 ms; no frame over 50 ms |
| Screen sizes | 1100×700 to 2560×1440, including 1920×1080 at 125% and 150%: **no overflow, no clipped controls**. Note: a 1366×768 screen at 125% is below the minimum; use 100%. |

### 5.2 Installer and packaging

| Check | Result |
|---|---|
| Build | `npm run dist` succeeded (NSIS, x64, per user, one click; unsigned) |
| Contents | Built app, the 5 branding files, the runtime libraries, the bundled Java matcher and its licences, `THIRD-PARTY-NOTICES.md`. **No** tests, docs, databases, keys, mail settings, `.env` files or HID software. |
| Icons | Program icon is the Glamzone G (extracted from the installed exe); window and tray use the brand icon |
| Packaged app (data folder redirected to E:) | Opens from its archive; sign-in, Visualise and backup work; the receipt logo loads (576×212 px, 44.0 mm); the fingerprint matcher reports ready; no broken images; `%APPDATA%` untouched; the installed app ignores every test switch |
| Install → upgrade → uninstall (silent, into `E:\…\install-test`) | The earlier build installed; the new installer upgraded it (program files replaced, archive identical to the build); the installed copy ran correctly; the uninstaller removed the program, both shortcuts and the uninstall entry, **and kept the data folder** |
| Side effect, restored | Starting the packaged app re-registers `glamzone://` links to itself; the development registration was put back afterwards |
| **Clean Windows 11 PC** | ⏳ Pending: Windows Sandbox is not installed on this PC (it needs administrator rights and a restart) |
| **Fresh Super Admin registration and recovery in the installed app** | ⏳ Pending: needs real Gmail (the installed app has no test mail server, by design) |

## 6. Outstanding manual tests

| # | Test | Needs | Procedure |
|---|---|---|---|
| M1 | Real Gmail: connect the account, verification code, reset code (the email has no link since 23 Nov 2026), "password changed" notice | Salon Gmail + App Password, internet | Installation guide §3 and §8 |
| M2 | Recovery key: Save as PDF and **print on paper**; sign in with the key | Printer (A4 or any) | Installation guide §3 |
| M3 | SP-90A: test receipts, real receipts with logo and prices, slant, long receipt, cut and feed, failure handling | Printer | Hardware procedures P1–P18, S1–S6 |
| M4 | Barcode scanner on every screen, known and unknown codes, all product types | Scanner, products | B1–B24 |
| M5 | **G2:** 2 volunteers, 44 scans, fixed decision rules | Reader, volunteers, **Step 0 tool (missing)** | Protocol Part A; procedures F1–F4 |
| M6 | Real check-in and check-out animations, overtime chip, reduced motion | Reader, 1 volunteer | F5–F12 |
| M7 | Clean Windows 11 install, first run, backups to USB, restore on another PC | Clean PC, USB drive | Installation guide; backup guide §5 |
| M8 | Performance on the salon PC at its real resolution and scaling | Salon PC | Compatibility report §1 |
| M9 | Overnight display-off test (only if "Allow display off" is wanted) | Salon PC, reader | Protocol Part B |

## 7. Changes made during testing

All are in `CHANGE-LOG.md`: 10 entries, covering 4 defect fixes, 1 sample-data fix, 2 test fixes, 3 new test files (2 entries) and 1 notices update. No business rule, permission or fingerprint setting was changed.

## 8. Evidence

`E:\Glamzone\TestData\final-run\`:
- `run1.log` (first run) and `run4-final.log` (final run);
- `e2e-Final\` (90 screenshots and `index.json`), `e2e-screens.log`, `e2e-flows.log`, `role-sweep.json`, `crash-check.log`;
- `perf\` (`perf.json`, `soak.json`, screenshots at each size);
- `packaged-check.json`, `installed-check.json`, `installed-exe-icon.png`, `asar-list.txt`, `dist.log`, `dist2.log`.

Test harness scripts: `E:\Glamzone\Temp\final-e2e\`.
