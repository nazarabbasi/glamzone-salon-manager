# Glamzone Salon Manager

An offline-first **Windows desktop application for running a beauty salon**: customer visits, billing and split payments, inventory with barcode scanning, thermal receipts, fingerprint staff attendance, financial reports and interactive analytics. It has two roles, with privacy rules enforced in the backend.

Built for a real salon and released as version **1.0.0**. Electron, React and SQLite, with no cloud dependency: all data stays on the salon's computer.

![Owner dashboard](docs/screenshots/owner-dashboard.png)

## Features

**Front desk (Admin)**
- **Customer visits:** services and the staff member who performed each one, with products used or sold, and corrections within the day.
- **Collect payment:** cash, card and online, split payments, part payments, change calculation, and an 80 mm thermal receipt with logo.
- **Customers:** search by name or phone number in any format; phone numbers stay masked for this role.
- **Service price list,** read-only.
- **Barcode scanning** on any screen: identify a product, see its stock, record use or a sale.
- **"My day" dashboard:** the employee's *own* collections today (total, cash, card, online) and the visits they recorded. It updates live after each payment.
- **Discounts** up to a limit set by the owner, with a reason, stored in a permanent history.

**Owner (Super Admin)**
- **Finance & reports:** revenue, money received, outstanding bills, expenses, cost of goods (weighted average cost), net profit, and CSV export.
- **Visualise:** 28 interactive charts with filters, period comparison and drill-down to the underlying records.
- **Staff & accounts:** employee profiles with encrypted CNIC numbers, job roles, the services each person performs, logins and per-employee discount limits.
- **Settings:** employee discount limit (slider), receipt printer, attendance rules, automatic sign-out, barcode scanner.
- **Activity log** with a tamper-evident hash chain.
- **Backup & restore:** automatic and USB backups with checksum and integrity verification.
- **Account recovery** by a six-digit email code (Gmail App Password stored with Windows DPAPI) or an offline recovery key.

**Attendance**
- **Fingerprint check-in and check-out** at the sign-in screen, using a DigitalPersona U.are.U 4500 reader and the SourceAFIS matcher. Includes late, overtime and correction rules, and a reception (kiosk) mode.

![Front-desk dashboard with "My day"](docs/screenshots/front-desk-dashboard.png)

## Security and privacy design

- **Backend checks:** every request goes through one IPC router that checks the session and permission. The renderer is sandboxed and only receives what the role may see.
- **Front-desk privacy:** bill totals, revenue, payment history and reports are never sent to the front desk. Customer phone numbers are masked in every response (`••••••••67`), including error details.
- **Protected data:**
  - passwords are hashed;
  - CNIC numbers are encrypted with a key ring protected by Windows DPAPI and a recovery key;
  - email credentials are kept out of the database and out of Git.
- **Database rules:**
  - payments and receipts can't be edited, only voided and re-entered;
  - a bill can never be overpaid or reduced below what has already been paid;
  - discount and visit corrections are recorded permanently.
- **Activity log:** stored as an append-only, hash-chained record.

## Tech stack

| Layer | Technology |
|---|---|
| Desktop shell | Electron 44 (context isolation, sandboxed renderer) |
| UI | React 19, React Router, custom design system |
| Build | electron-vite, electron-builder (NSIS, per-user installer) |
| Database | SQLite through better-sqlite3, with 15 versioned migrations |
| Email | nodemailer over Gmail SMTP |
| Biometrics | DigitalPersona SDK and SourceAFIS (Java), with a bundled runtime |
| Tests | Node's built-in test runner inside Electron: 415 tests |

## Getting started

Requirements: Windows 10/11 x64 and Node.js 20+.

```bash
npm install
npm run dev        # start the app in development mode
npm test           # run the test suite (temporary databases only)
npm run dist       # build the Windows installer
```

The fingerprint matcher is built locally with `npm run biometrics:setup`; its output is not committed. Without it, the 4 real-matcher tests are skipped, and the rest of the app works normally.

On first run, Glamzone asks for the salon's Gmail sending account, which must use an App Password, and then creates the owner account and recovery key.

## Project structure

```
src/main/        Electron main process: IPC router, services, security, database and migrations, backups
src/preload/     the narrow, typed API exposed to the renderer
src/renderer/    React UI (pages, components, design system)
tests/           415 tests: services, routes, privacy, migrations, Visualise checked against an independent oracle
docs/            user guides, installation, hardware, security, test and release reports
```

## Documentation

- [Installation guide](docs/final-testing/INSTALLATION-GUIDE.md)
- [Owner guide](docs/final-testing/SALON-ADMIN-USER-GUIDE.md)
- [Front-desk guide](docs/final-testing/FRONT-DESK-GUIDE.md)
- [Quick start](docs/final-testing/QUICK-START-GUIDE.md)
- [Backup and recovery](docs/final-testing/BACKUP-AND-RECOVERY-GUIDE.md)
- [Hardware checklist](docs/final-testing/CLIENT-HARDWARE-CHECKLIST.md)
- [Security and licensing report](docs/final-testing/SECURITY-AND-LICENSING-REPORT.md)
- [Final release report](docs/FINAL-RELEASE-REPORT.md)

## Author

Developed by **Nazar Abbasi**.

© 2026 Nazar Abbasi. All rights reserved. Third-party components are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). HID/DigitalPersona software is not included and is subject to HID's own licence.
