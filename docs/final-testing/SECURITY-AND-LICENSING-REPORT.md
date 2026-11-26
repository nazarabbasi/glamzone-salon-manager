# Security and licensing report

**Date:** 22 November 2026. **Version:** Glamzone Salon Manager 0.1.0 (build of 22 Nov 2026).
**Method:** code review of the security-critical modules plus automated tests (all passing; see `FINAL-TEST-REPORT.md`). Items marked **Manual** need real hardware, a real Gmail account or a second computer, and are not yet done.

## 1. Summary

| Area | Verdict | Evidence |
|---|---|---|
| Password storage | ✅ Strong | scrypt (N = 2^15, r = 8, p = 1), 16-byte random salt per password, constant-time comparison. `security/password.js`; `password.test.mjs`. |
| Sign-in protection | ✅ | 5 wrong passwords lock the account for 15 minutes; every failure is logged. `auth.test.mjs`. |
| Sessions | ✅ | Ends after 10/15/30/60 idle minutes (owner's choice, default 30); background checks never extend it; the backend refuses everything after expiry. A password reset ends every session of that user. `idleTimeout.test.mjs`, `developmentPhase.test.mjs`. |
| Permission boundaries | ✅ | Enforced in the main process for every request. The test suite checks all 141 protected routes: Admin refused (and logged) on every owner-only route; signed-out windows refused on all of them; Super Admin allowed on all. UI check: Admin sees "This page is for the salon owner" on all 10 owner-only pages and no amounts elsewhere. `auth.test.mjs`, `finalPhase.test.mjs`, `financial-privacy.test.mjs`, UI role sweep 48/48. |
| Financial privacy (Admin) | ✅ | Every route an Admin can call is scanned for money fields; the only amount an Admin receives is the amount due at Collect Payment. Visualise (`analytics.view`) is Super Admin only and counted as financial. |
| Email recovery | ✅ (code) / **Manual** (real Gmail) | Six-digit codes (the email has no link since 23 Nov 2026; the never-sent 256-bit token salts the code hash), 20-minute expiry, single use, only the newest email valid, only hashes stored, 5 wrong codes → 15-minute block that cancels outstanding codes, the reply never reveals whether an address is registered, a reset changes only the password (never the recovery key or CNIC key). `emailRecovery.test.mjs` (including a real SMTP exchange with a local server). **Real Gmail delivery not yet tested.** |
| Gmail App Password | ✅ | Stored only in `mail-settings.json` in the app's data folder, encrypted with Windows DPAPI (Electron safeStorage): unreadable on another computer or by another Windows user. Never in the database, the renderer, backups, logs, Git or the installer. After setup it cannot be replaced from the sign-in screen (requires the owner's password in Settings). `emailRecovery.test.mjs`, `finalPhase.test.mjs`. |
| Recovery key | ✅ (code) / **Manual** (printing) | 160 random bits, shown once, only a hash stored, never logged; single use, then replaced; rate-limited; works when the owner is locked out. Copy, save as text, save as branded PDF, print (Windows dialog, never automatic). `recovery.test.mjs`, `developmentPhase.test.mjs`. **Printing the recovery key on paper not yet tested.** |
| CNIC encryption | ✅ | AES-256-GCM per value; the CNIC key is protected by Windows on this computer and sealed with a key derived (scrypt) from the recovery key inside the database. A new recovery key re-seals it; nothing is ever silently replaced; a copied key file is useless on another computer. Show CNIC needs the owner's password and is logged without the number. `staffCnic.test.mjs`. |
| Activity Log integrity | ✅ | Append-only (database triggers refuse UPDATE and DELETE). Each record is chained to the previous one by SHA-256; "Verify" detects any change or removal. No route can edit or delete entries. `activityLog.test.mjs`, `schema.test.mjs`. |
| Backup and restore | ✅ | Checked copies (checksum and full SQLite check); restore needs the password and typing RESTORE (and an extra confirmation for another installation); a pre-restore backup is made first; any failure puts the previous database back; an interrupted restore (power cut) is undone at the next start. `backups.test.mjs` (20 tests). |
| Unexpected shutdown | ✅ | Database in WAL mode with full sync. A process killed in the middle of writes left an intact database with only whole transactions. If the window process crashes, it is signed out and reloaded. `finalPhase.test.mjs`; crash check on the built app (`TestData\final-run\crash-check.log`). |
| Window hardening | ✅ | Context isolation, sandbox, no Node.js in the page, navigation and new windows blocked, every browser permission denied except clipboard write, strict CSP in print windows. |
| Test hooks | ✅ | Every test switch (test SMTP, print-to-PDF, test save folder, shortened minutes) is ignored by the installed app (`app.isPackaged`). |

**No security defect was found** in this phase. One reliability defect was fixed: a crashed window used to stay blank (change log #9).

## 2. Public (signed-out) routes, reviewed one by one

| Route | Why it is public | Protection |
|---|---|---|
| `auth:getSetupState`, `auth:sessionStatus`, `auth:me`, `app:getInfo` | The sign-in screen needs them | Return no business data; `app:getInfo` hides the database location from non-owners |
| `auth:mailStatus`, `auth:setupMailAccount`, `auth:setupStart`, `auth:setupOwner` | First-run setup | Refused once the owner exists (CONFLICT); the mail account is checked by signing in to Gmail first; attempts limited |
| `auth:login`, `auth:recoverOwner` | Sign-in and recovery key | Lockout and rate limits; everything logged |
| `auth:requestPasswordReset`, `auth:resetPassword`, `auth:takeResetLink` | Forgot password | Same reply for every address; codes hashed, limited and single-use |
| `attendance:status`, `attendance:punch`, `attendance:readerEvent` | Fingerprint kiosk works without anyone signed in | Matching happens in the main process; a punch only records the time for the matched employee |
| `scan:status`, `scan:identify` | Scanning a product on the sign-in screen | Refused while the owner has the scanner switched off; never returns prices or costs; stock actions need sign-in |

## 3. Data on disk (installed app)

`%APPDATA%\Glamzone Salon Manager\`:

| File | Contents | Protection |
|---|---|---|
| `data\glamzone.db` | All salon records | Windows account permissions. CNICs inside are encrypted; passwords and codes are hashes. **Keep the PC's Windows account password-protected.** |
| `mail-settings.json` | Sending Gmail address and App Password | App Password encrypted with DPAPI (this Windows user on this PC only) |
| `cnic-keys.json` | CNIC key | DPAPI |
| `fingerprint-templates.json` | Fingerprint templates | Encrypted; never in backups; useless on another PC |
| `backups\` | Database backups | Contain customer and business data; keep the USB backup drive secure (warning shown in the app) |

## 4. Licensing

| Component | Licence | Shipped? | Action needed |
|---|---|---|---|
| Electron, React, React Router, better-sqlite3 (SQLite), nodemailer and others | MIT / MIT-0 / 0BSD / public domain | Yes | None. Texts in `THIRD-PARTY-NOTICES.md`, installed with the app. |
| SourceAFIS and its Java libraries | Apache-2.0 (slf4j: MIT) | Yes | None. Licence and NOTICE files installed in `resources\biometrics\licenses`. |
| Eclipse Temurin Java 21 runtime (minimal) | GPLv2 with Classpath Exception | Yes | None. Notices in `resources\biometrics\runtime\legal`. |
| `@digitalpersona/websdk`, `@digitalpersona/fingerprint` (HID) | MIT | Yes | None. MIT texts included. |
| **HID Authentication Device Client 5.2.0.50** | HID On-Premise Software EULA (Jan 2023) | **No** (verified: no HID files in the installer) | **Written confirmation needed, see below.** |
| HID DigitalPersona 4500 driver | HID / Windows Update | **No** | Installed from HID or Windows Update on the salon PC. |
| Glamzone logo artwork | The salon's own (supplied by the owner) | Yes (raster PNG/ICO) | None. A vector master is optional for large prints. |

**No component requires fees or recurring payments, and no paid service is used.**

### 4.1 HID licensing: what must be confirmed in writing before deployment

The HID Authentication Device Client is a free public download, but its EULA grants the licence *"in consideration of payment of the applicable license fee… as indicated by the Purchase Documents"*. Its sections 2, 3.1 and 3.2 also forbid redistributing it or including it in another product (which is why Glamzone does not bundle it).

**Before go-live, get a written reply (email is enough) from HID support or the reader's authorised reseller confirming all of the following:**

1. The **HID Authentication Device Client** (version 5.2.0.50 or the current one) may be **used free of charge** with a **purchased DigitalPersona U.are.U 4500** reader.
2. The use is a **single-site staff attendance system** in the salon's own business (internal business operations, no resale).
3. The salon installs the Client itself from HID's official download and accepts the EULA as the licensee. Glamzone (a separate program) only talks to it on the same PC, and **does not redistribute** it.
4. Using the **@digitalpersona/websdk** and **@digitalpersona/fingerprint** JavaScript packages (MIT) inside Glamzone to talk to the Client is permitted.
5. *(Optional)* No additional licence fee applies when the Client is used with a reader bought from a reseller.

Keep the reply with the handover documents. **Until it is received, the attendance module should be treated as not cleared for production** (the rest of Glamzone is unaffected).

*This is a technical summary, not legal advice.*

## 5. Recommendations (not defects)

1. **Windows account:** give the salon PC a Windows password, and do not share that Windows account. The database is protected by the account's file permissions.
2. **USB backup drive:** keep it locked away; it contains customer data.
3. **Installer signing:** the installer is unsigned, so SmartScreen warns once ("More info → Run anyway"). A code-signing certificate costs money and is therefore **not** proposed; the warning is acceptable for a single installation.
4. **Error log file:** the installed app writes errors only to the console, which nobody sees. A small error log file would help support. This would be a new feature, so it has not been added. Decide whether you want it.
