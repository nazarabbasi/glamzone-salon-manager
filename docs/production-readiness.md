# Glamzone fingerprint attendance: production-readiness report

**Date:** 22 November 2026
**Scope:** the attendance module, its installer, licensing, and the client's hardware.
**State of the code:** uncommitted on top of `8d1a323`. Nothing has been committed or pushed.

## 1. Verdict

**Not yet ready for production. Ready for a supervised pilot once G2 passes.**

The software is functionally complete. It has been tested on the real DigitalPersona 4500 (15/15 checklist steps). The open items are validation, licence confirmation and on-site checks, not missing features.

| Area | Status |
|---|---|
| Attendance functions (Stage 3) | ✅ Done. Automated, simulated and real-reader tests pass. |
| Real-reader integration (15-step checklist) | ✅ Passed on 22 Nov 2026 |
| G1 validation | ✅ Accepted: original G1 re-test plus replacement retest (Rafay, Sharjeel) |
| Abubakar's original anomaly | ⚠️ **Unresolved.** Recorded as such. |
| **G2 validation** (2 more volunteers) | ⏳ **Pending.** Protocol ready (`docs/attendance-validation-protocols.md`, Part A). |
| Threshold 40 / 3 impressions / agreement 60 | ⏳ **Provisional** until G2 |
| **Overnight display-off test** | ⏳ **Pending.** Protocol ready (Part B). The screen stays on until then. |
| HID software licence | ⚠️ Reviewed. **Not bundled.** One question to confirm with HID or the reseller (section 4). |
| Installer | ✅ Builds (164 MB) and the packaged app works. ⏳ Clean-machine install test pending. |
| Client laptop (4 GB RAM) | ⚠️ Works, with little headroom. **Upgrade to 8 GB recommended** (section 6). |
| Final technical documentation | ✅ `docs/fingerprint-attendance.md` |

## 2. Validation results to date

| Test | Kind | Result |
|---|---|---|
| Unit tests | Automated | **314/314** |
| Real-app scripts (all modules, built app) | Automated | All pass. Attendance script **45/45** after the refresh fix. |
| Step 0 retest and G2 tool flows | Simulated hardware (synthetic fingers, real matcher) | 21/21 and 8/8 |
| Original Step 0 validation | Real reader, 3 volunteers | 0 different-person errors; highest different-person score 19.8 |
| G1 re-test | Real reader | 15/15 suspect not-enrolled fingers refused |
| G1 replacement (Rafay, Sharjeel) | Real reader | **10/10 not-enrolled refused** (highest 29.7); **12/12 genuine identified** |
| 15-step Glamzone hardware checklist | Real reader | **15/15 passed.** 11 records, each matching its on-screen confirmation. |

**No zero false-match rate is claimed.** Samples are small, and G2 will add about 190 more comparisons.

## 3. Privacy and security, as built

- **No fingerprint images are stored.**
- **Templates:** encrypted with AES-256-GCM, one key per finger, each key protected by Windows DPAPI. They are kept outside the database and never included in backups.
- **Permissions are enforced by the main process, not the screen.** In the real-reader test, all 9 Super Admin-only actions were refused when called with the Admin account.
- **Consent** is recorded before enrolment. Withdrawing consent deletes the fingerprint data and keeps the attendance history.
- **Not spoof-proof.** SourceAFIS has no liveness detection, and HID's "fake finger" claim is unverified.

## 4. HID licence and redistribution

### What Glamzone ships

| Component | Licence | Redistribution |
|---|---|---|
| `@digitalpersona/websdk` 1.1.0, `@digitalpersona/fingerprint` 1.0.0 (HID) | MIT | ✅ Allowed with the licence text, which is included |
| SourceAFIS 3.18.1 and its Java libraries | Apache-2.0 (slf4j: MIT) | ✅ Allowed with licence and NOTICE files, which are included |
| Eclipse Temurin 21 minimal runtime | GPLv2 with Classpath Exception | ✅ Allowed with `runtime/legal/`, which is included |
| Electron, React, React Router, better-sqlite3 and others | MIT, 0BSD; SQLite is public domain | ✅ Allowed with licence texts, which are now included in `THIRD-PARTY-NOTICES.md` |

### What Glamzone must NOT ship: the HID Authentication Device Client

- **Version:** 5.2.0.50. This is the background service (`DPAgent`/`DpHost`) that the browser library talks to.
- **Read from:** the copy installed on this PC.
- **Terms:** the client is governed by HID's **On-Premise Software End User License Agreement (Version January 2023)**. The installer shows it, and the installing person accepts it.
- **What the agreement says:**
  - **Section 2:** a non-transferable, non-sublicensable right to use the software *"solely for Licensee's internal business operations, and not for further resale"*. Copies are allowed only as needed for that use and for backup.
  - **Section 3.1:** *"Licensee may not sell, license, sublicense, lend, rent, lease, or otherwise transfer the Software to a third party."*
  - **Section 3.2:** may not *"incorporate the Software in whole or in part in any other software or product"*.
  - **Section 3.3:** may not publish benchmark results of the HID software to third parties without HID's consent. This report's performance figures are for Glamzone's own components, not HID's.
  - **Section 8:** the licensee is responsible for notices and consents from end users. Glamzone's consent step supports this.

**Conclusion:**
- **Glamzone must not bundle or re-host the HID client.**
- The **salon** downloads it from HID's official page and installs it, accepting the EULA as the licensee.
- The published SHA-256 must be checked:
  - EXE: `c5268289cf772fe288deac4cfc12e09bcc7055c29c7ebfa569d53570ee5e977a`. This matches the copy used in testing.
  - MSI ZIP: `96c35aae340f1c3617f90dad6dfafd05559131a401f83dd5e44e96f2cd7ea3a4`.
- The 4500 **driver** is likewise installed from HID or Windows Update, not by Glamzone.

**One point needs confirmation, and is not legal advice.** The EULA's grant is worded *"in consideration of payment of the applicable license fee… as indicated by the Purchase Documents"*. Yet HID offers this client as a public download with no purchase step, and the salon will have bought the reader. **Recommendation:** before go-live, the salon (or Nazar on its behalf) emails HID support or the reader's reseller to confirm in writing that the Device Client may be used free of charge with a purchased U.are.U 4500 for a single-site attendance system. Keep that reply with the handover documents.

## 5. Production installer review

| Item | Finding | Action |
|---|---|---|
| Build | `npm run dist` → `dist\Glamzone Salon Manager Setup 0.1.0.exe`, **164 MB**, 508 MB once installed. NSIS **one-click, per-user** install (`%LOCALAPPDATA%\Programs`), no administrator rights needed. | — |
| Native database module | The first build attempt failed: electron-builder tried to recompile better-sqlite3, which needs Visual Studio. The app uses better-sqlite3's bundled, version-independent prebuilt binary, so recompiling isn't needed. | **Changed:** `"npmRebuild": false` in `package.json` `build`. The app was retested afterwards: unit tests 314/314, real-app test 29/29. |
| Packaged smoke test | The installed-layout app starts, creates its database, and finds the matcher and the encrypted store (4/4). | — |
| Data location | The installed app always uses `%APPDATA%\Glamzone Salon Manager\data`; it ignores test overrides by design. Uninstalling **keeps** the data (electron-builder default). | My smoke test created test data there; I checked it and deleted it. |
| Code signing | **Unsigned.** Windows SmartScreen will show "Windows protected your PC", so the first run needs *More info → Run anyway*. | A code-signing certificate costs money every year, so not purchased. Accept the one-time warning and document it for the installer. |
| Icon and publisher | Default Electron icon; `author` missing, so the publisher shows blank. | Add an icon (`build/icon.ico`) and an `author` before the final build. Needs your decision on the name and icon. |
| Size | Electron 235 MB; matcher runtime and libraries 101 MB; better-sqlite3 27 MB (includes binaries for other platforms); 49 MB of language files. | Optional savings of about 70 MB: `electronLanguages: ["en-US"]`, and exclude non-Windows prebuilt binaries. Not required. |
| Prerequisites | Windows 10/11 64-bit (x64 only, no ARM); HID Device Client 5.2.0.50; 4500 driver. | Listed in the installation checklist (technical doc, section 9) |
| Start with Windows | Registers the **installed** exe with `--reception` (HKCU Run). Tested on the development build only. | **Pending:** install on a clean Windows 11 machine or a test Windows account, then check start-up, the tray, the matcher and the uninstall. |
| Developer note | `npm install` runs `electron-rebuild` (postinstall), which also needs Visual Studio on this PC and fails without it. The app doesn't need it, because it uses the prebuilt binary. | Low priority. Consider removing the postinstall rebuild later. |

## 6. Performance and the client's 4 GB laptop

**Measured on this development PC:** Intel i5-8350U, 8 GB RAM, SATA SSD, Windows 11 Pro. These are measurements of the **packaged** app, not of the client's laptop.

| Process | Memory (working set) |
|---|---|
| Glamzone: main, GPU, renderer and utility processes, attendance on, Attendance page open | **385 MB** (private 214 MB) |
| Matcher (Java, heap capped at 256 MB), 201-template gallery loaded | **182 MB** |
| HID Device Client services | about 54 MB |
| **Total for Glamzone with attendance** | **about 620 MB** |

| Speed (201 templates, about 33 staff × 2 fingers × 3 impressions) | Result |
|---|---|
| Template extraction per scan | median **56 ms** (first scan after start-up 1.3 s; Glamzone warms the matcher up in advance) |
| 1:N identification | median **11 ms**, worst 81 ms |
| Matcher start-up | 0.5 s |

**Assessment for 4 GB RAM:**
- Windows 11 on its own typically uses about 2.5–3.5 GB on a 4 GB laptop.
- Glamzone's roughly 0.6 GB fits, but leaves very little headroom.
- With a browser or WhatsApp Desktop also open, Windows will page memory to disk. The result is slow start-up and screen lag, worst on a hard disk.
- Matching speed itself isn't the problem: about 70 ms of work per scan.

**Recommendations, in order:**
1. **Check the client laptop first** (5 minutes). Task Manager → Performance shows:
   - Memory: in use, and "Slots used: x of y". If it says "1 of 2", an upgrade is easy. If the memory is soldered, an upgrade isn't possible.
   - Disk: SSD or HDD.
   - CPU model.
2. **Upgrade to 8 GB RAM.** This is the main recommendation. It's a one-off hardware purchase for the salon, often low-cost when a slot is free.
3. **SSD:** if the laptop has a hard disk (HDD), replacing it with an SSD has the biggest single effect on start-up and responsiveness.
4. **If no upgrade is possible:** use the laptop as a dedicated reception PC with only Glamzone open. Then test it on site for a day: check memory in use stays under about 85% and that check-in confirmations appear within 1 second.

## 7. Open items before go-live

| # | Item | Owner | Blocking? |
|---|---|---|---|
| 1 | **G2** with two new volunteers (protocol Part A); then fix the threshold, impressions and agreement | Nazar + volunteers; Claude analyses | **Yes** |
| 2 | **Overnight display-off test** (protocol Part B). Until it passes, the screen stays on (the safe default). | Nazar | No, because the screen-on default is safe |
| 3 | HID written confirmation of the Device Client terms (section 4) | Salon / Nazar | Yes, before handover |
| 4 | Clean-machine install test of the installer (start-up, tray, matcher, uninstall) | Claude + Nazar | **Yes** |
| 5 | Client laptop check and RAM decision (section 6) | Nazar / salon | Strongly recommended |
| 6 | App icon and publisher name; final version number | Nazar decides | No |
| 7 | Enrol real staff only **after** items 1, 3 and 4 | Salon | — |
| 8 | Priority 4: ZIP of screenshots of every screen, plus a README | Claude | No, after review |
| 9 | Cosmetic: the sign-in clock shows "01:05 am" but overlays show "1:05 am" | — | No |

## 8. Changes in this round (all uncommitted)

- `src/renderer/src/context/AttendanceContext.jsx`, `pages/attendance/AdminToday.jsx`, `pages/attendance/DayReport.jsx`: views refresh immediately after a check-in or check-out (fault found in the real-reader test).
- `package.json`: `"npmRebuild": false` (installer build).
- `THIRD-PARTY-NOTICES.md`:
  - corrected Java module list;
  - application libraries and their licence texts added;
  - HID client terms summarised.
- `docs/fingerprint-attendance.md`: final technical document.
- `docs/attendance-validation-protocols.md`: G2 and overnight protocols (new).
- `docs/production-readiness.md`: this report (new).
- **Step 0 tool** (outside the repository):
  - section 6 now runs one finger per block with "Continue" pauses, and saves as `g2-…`;
  - `results/CANONICAL-RESULTS.md` added.
