# Production-readiness checklist

**Status:** ✅ done · ⏳ waiting for you · ⛔ blocked.

Glamzone goes into salon use only when every line is ✅, or you have accepted the line in writing in the "Decision" column.

## A. Software

| # | Item | Status | Evidence / next step | Decision |
|---|---|---|---|---|
| A1 | Full automated suite passes | ✅ 385/385 | `TEST-RESULTS.md` | |
| A2 | End-to-end UI: all screens, flows, roles | ✅ 90/90, 41/41, 48/48 | `FINAL-TEST-REPORT.md` §2.4 | |
| A3 | Visualise figures equal the records (all widgets, filters, comparisons, drill-down) | ✅ | `visualiseOracle.test.mjs`; 399 runs on large data | |
| A4 | Migrations and integrity | ✅ | `finalPhase.test.mjs`, `schema.test.mjs` | |
| A5 | Security review | ✅ no defects | `SECURITY-AND-LICENSING-REPORT.md` | |
| A6 | Crash and power-cut safety | ✅ | `finalPhase.test.mjs`, crash check, `backups.test.mjs` | |
| A7 | Performance, memory, animation, screen sizes (development PC) | ✅ | `FINAL-TEST-REPORT.md` §5.1 | |
| A8 | Every change recorded | ✅ | `CHANGE-LOG.md` | |
| A9 | Review of the test results, then commit | ✅ committed / ⏳ push | Commit `75410a7` on `main` (23 Nov 2026). **No Git remote is configured**, so nothing could be pushed yet | |
| A10 | Final fixes: customer phone privacy, service price list | ✅ | `finalFixes.test.mjs`, the phone check in `financial-privacy.test.mjs`, the built-app check (23/23) and the packaged 1.0.0 check (29/29) | |

## B. Installer

| # | Item | Status | Evidence / next step | Decision |
|---|---|---|---|---|
| B1 | Installer built | ✅ | `Builds\dist\Glamzone Salon Manager Setup 1.0.0.exe` (SHA-256 `331E8596…D3D0CC`), rebuilt 26 Nov 2026 | |
| B2 | Branding, icons, printer and scanner support, matcher and licences packaged; no HID software; no secrets | ✅ | `FINAL-TEST-REPORT.md` §5.2 | |
| B3 | Install, upgrade and uninstall (development PC, test folder) | ✅ | Same | |
| B4 | Version number | ✅ 1.0.0 | Owner decision, 23 Nov 2026 | |
| B5 | Clean Windows 11 PC: install and first run | ⏳ | Installation guide | |
| B6 | Fresh Super Admin registration with real Gmail; reset by email; recovery key | ⏳ | M1, M2 | |
| B7 | Backup to USB; restore on another PC | ⏳ | Backup guide §5 | |

## C. Hardware

| # | Item | Status | Next step | Decision |
|---|---|---|---|---|
| C1 | SP-90A receipts with logo and item prices | ⏳ | Procedures P1–P18 | |
| C2 | Slant resolved (mechanical checks and ruler measurement) | ⏳ | S1–S6 | |
| C3 | Barcode scanner on every screen and action | ⏳ | B1–B24 | |
| C4 | G2 fingerprint validation (44 scans, fixed rules) | ⛔ **Step 0 tool not on this PC** | Tell me where it is, or approve rebuilding it from the protocol | |
| C5 | Real check-in and check-out animations | ⏳ | F5–F12 (after G2) | |
| C6 | Production fingerprint settings decided by G2 (threshold never below 40) | ⏳ | After C4 | |
| C7 | Salon PC: performance at its real resolution | ⏳ | On site | |

## D. Licensing and legal

| # | Item | Status | Next step | Decision |
|---|---|---|---|---|
| D1 | Open-source licences and notices shipped | ✅ | `THIRD-PARTY-NOTICES.md` | |
| D2 | HID software not bundled | ✅ | Verified in the package | |
| D3 | **HID written confirmation** (free use of the Device Client with a purchased 4500, single-site attendance) | ⏳ | Email HID or the reseller; see the security report §4.1 | |
| D4 | Employees' fingerprint consent recorded before enrolment | ⏳ | At enrolment | |

## E. Handover

| # | Item | Status |
|---|---|---|
| E1 | Installation guide | ✅ `INSTALLATION-GUIDE.md` |
| E2 | User guide | ✅ `SALON-ADMIN-USER-GUIDE.md` |
| E3 | Backup and recovery guide | ✅ `BACKUP-AND-RECOVERY-GUIDE.md` |
| E4 | Recovery key stored (PDF on a USB stick, plus paper), separately from the PC | ⏳ At setup |
| E5 | USB backup drive set up and the first backup checked | ⏳ At setup |
| E6 | Front-desk logins created; each person changed their temporary password | ⏳ At setup |
