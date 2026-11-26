# Hardware compatibility report

**Date:** 22 November 2026.

**Legend:**
- ✅ **Verified**: tested on the real device.
- 🧪 **Automated / simulated only**: not proof of real-hardware behaviour.
- ⏳ **Pending**: needs the device and your participation (see `HARDWARE-TEST-PROCEDURES.md`).

**No physical hardware test was performed in this final phase.** Earlier phases are listed with their dates.

## 1. PC

| Item | Requirement | Development PC (measured) | Salon PC |
|---|---|---|---|
| Windows | 10 or 11, **64-bit x64** (HID has no ARM support) | Windows 11 Pro x64 | ⏳ To confirm |
| Memory | 8 GB recommended | 8 GB; Glamzone uses about 450 MB at the sign-in screen and about 600–710 MB in use, with no growth over 10 rounds of every page | ⏳ Check on site (target: total memory in use below about 85%) |
| Processor / graphics | Any recent dual-core; any GPU | i5-8350U, Intel UHD 620: about 60 fps during page and chart animations | ⏳ |
| Screen | at least 1100 × 700 usable (CSS pixels) | Checked 1100×700 to 2560×1440, including 1920×1080 at 125% and 150% Windows scaling: no horizontal overflow, no clipped buttons or figures | ⏳ Check at the salon's real resolution and scaling. **Note:** a 1366×768 laptop at 125% scaling gives only 1093×614, below the minimum; use 100% scaling on such a screen. |
| Disk | About 520 MB for the app and the fingerprint runtime, plus data and backups | Installer 175 MB; installed 511 MB | ⏳ |

## 2. Hoin SP-90A thermal printer (Windows name "POS-80-Series", USB, 203 dpi, 576-dot head)

| Check | Status | Notes |
|---|---|---|
| Driver geometry | ✅ Probed 22 Nov 2026 (no printing) | The driver accepts only widths up to 72.1 mm and lengths of 60–3200 mm. Glamzone sends exactly 72 mm × the measured receipt height. |
| Receipt printing (earlier phase) | ✅ One physical receipt confirmed "all good and perfect" by the owner (22 Nov 2026), before the logo and item prices were added | |
| Page width, length, END marker, logo size | 🧪 Automated: every generated page is exactly 72 mm wide and 60–3200 mm long; the long test receipt is about 34 cm; the logo is 576 × 212 px shown at 44.0 mm (also checked in the installed build) | |
| Receipt **with logo and item prices** on paper | ⏳ Pending | Procedure P4–P18 |
| 1–3° diagonal slant | ⏳ Pending: **likely mechanical** | The print head prints each dot row straight across; Glamzone sends no rotation, scaling or margins. A slant means the paper is feeding at an angle: re-seat the roll, set the 80 mm guide, pull the paper out straight, latch both sides of the cover, try another roll. See procedure S1–S6 with the ruler measurement. |
| Long receipts, cutting, paper feed | ⏳ Pending | Procedure P5–P8 |
| Printer off or paper out | 🧪 Automated: a failed print is reported and the payment stays saved | Procedure P16 confirms on the device |

## 3. USB barcode scanner (keyboard-wedge mode)

| Check | Status | Notes |
|---|---|---|
| Brand / model | Any scanner in **USB HID keyboard** mode that sends **Enter** after the code | Detection: characters at most 45 ms apart, at least 4 characters, ending with Enter. |
| All screens, pop-up, field protection, unknown codes, pieces / container / measured actions, Receive stock, New sale | 🧪 Simulated: 41/41 UI checks passed on the built app, using real keyboard events typed a few ms apart as a scanner does (`TestData\final-run\e2e-flows.log`) | |
| Real scanner on every screen | ⏳ Pending | Procedure B1–B24 |

## 4. DigitalPersona 4500 fingerprint reader (HID)

| Check | Status | Notes |
|---|---|---|
| Reader works with Glamzone (capture, enrol, identify, punch) | ✅ Earlier phase: 15/15 real-reader checklist steps passed (see `docs/fingerprint-attendance.md`, section 7) | |
| Original validation (3 volunteers, 66 trials) and G1 retests | ✅ Earlier phases: 0 different-person errors | |
| **G2: 2 new volunteers, 44 scans** | ⏳ **Pending, and blocked:** the Step 0 validation tool (`Fingerprint-Step0`) is not on this PC | Provisional settings stay: threshold 40, agreement 60; **not changed** in this phase |
| Real check-in / check-out animations | ⏳ Pending | Shown so far only as a labelled simulated display; procedure F5–F12 |
| Packaged matcher | ✅ The installed build starts its bundled Java matcher: "ready", "matcher installed" (test data folder) | |
| HID Device Client licence | ⏳ Written confirmation needed | See `SECURITY-AND-LICENSING-REPORT.md` section 4.1 |
| Spoofing | Known limitation | SourceAFIS has no liveness detection; not spoof-proof |

## 5. Network and email

| Check | Status |
|---|---|
| Works fully offline | ✅ Everything except sending emails |
| Gmail (App Password over SMTP) | 🧪 Automated against a local SMTP server. ⏳ **Real Gmail delivery pending** (needs your Gmail account and App Password) |
