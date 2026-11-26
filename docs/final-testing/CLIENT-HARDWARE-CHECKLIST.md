# Client computer: hardware, drivers and software checklist

**For:** the person preparing the salon computer for Glamzone Salon Manager 1.0.0.
**Based on:** the project configuration (Electron 44 x64, NSIS per-user installer, bundled fingerprint matcher and Java runtime) and `HARDWARE-COMPATIBILITY-REPORT.md`.

## 1. The computer

| Item | Requirement |
|---|---|
| Windows | **Windows 11 (recommended) or Windows 10, 64-bit x64**, kept up to date. ARM computers are not supported (the HID fingerprint software is x64 only). |
| Memory (RAM) | 4 GB minimum; **8 GB recommended** (Glamzone uses about 450–710 MB). |
| Storage | 2 GB free for Glamzone (about 511 MB installed) plus room for data and backups; **an SSD with 10 GB or more free is recommended**. |
| USB ports | One per device: receipt printer, barcode scanner, fingerprint reader, plus one for the backup USB drive (4 in total). Use the computer's own ports or a **powered** hub; an unpowered hub can drop the fingerprint reader. |
| Screen | 1920 × 1080 recommended (Windows scaling 100%, 125% or 150%). Minimum usable area 1100 × 700. On a 1366 × 768 screen, use 100% scaling. |
| Windows account | A Windows user **with a password** for the salon. Glamzone and its data belong to that Windows user. |
| Permissions | **Glamzone itself needs no administrator rights** (it installs per user). Administrator rights are needed once to install the HID fingerprint driver and HID Authentication Device Client, and possibly the printer driver. |
| Internet | Only needed during setup (Gmail verification) and for password-reset emails. Glamzone otherwise works offline. |
| Backup drive | A USB flash drive or external disk kept for Glamzone backups. |

## 2. Components

| Component | Required hardware/software | Driver or installer | Official download link | Installation instructions |
|---|---|---|---|---|
| **Glamzone Salon Manager 1.0.0** | The computer above | `Glamzone Salon Manager Setup 1.0.0.exe` (supplied; SHA-256 `331E8596…D3D0CC`) | Supplied with this handover. Not downloaded from the internet. | Double-click; if SmartScreen appears: **More info → Run anyway** (the installer is not code-signed). Installs automatically for the current user. Everything Glamzone needs is inside the installer: no .NET, Java, Visual C++ or other runtime to install. |
| **Hoin SP-90A thermal receipt printer** | The printer, USB cable, 80 mm thermal paper | **POS-80-Series** driver (the 80 mm POS driver for this printer) | The CD supplied with the printer, or Hoin's download page: <https://www.hoinprinter.com/en/download> (pick the 80 mm / your exact model from the printer's label). We could not open that page to confirm the exact file, so check the model name before downloading. Never use third-party "driver download" sites. | Windows may not install a working driver on its own: if "POS-80-Series" does not appear under Settings → Bluetooth & devices → Printers & scanners after plugging in, install the driver. Then print a Windows test page. In Glamzone: Settings → Receipt printer → choose **POS-80-Series**, width **72 mm** → **Test print**. |
| **POS-80-Series printer driver** | Part of the printer row above | Windows printer driver | Same as above | Separate driver: **yes, usually** (Windows does not reliably include it). Install it before configuring Glamzone. |
| **USB barcode scanner** | Any scanner that works as a **USB keyboard** (HID keyboard mode) and sends **Enter** after each code | **None.** Windows installs it automatically as a keyboard | None needed. Use the scanner's own manual for its setting barcodes. | Plug it in. If needed, scan the manual's barcodes for "USB HID keyboard" and "Enter suffix", and set the keyboard layout to English (US/UK). Test in Notepad: a scan must type the code and start a new line. In Glamzone: scan a product anywhere → the product pop-up opens; an unknown code says it is not found. |
| **DigitalPersona 4500 fingerprint reader** (optional, for attendance) | HID DigitalPersona U.are.U 4500 reader, USB | **HID DigitalPersona 4500 Non-WBF Driver 4.1.1.221** (the legacy driver, not the Windows Hello one) | HID official page: <https://www.hidglobal.com/media/7061> (HID driver list: <https://www.hidglobal.com/drivers>) | Separate driver: **yes**. Windows may load a Windows Hello (WBF) driver on its own, which Glamzone cannot use. Install the Non-WBF driver as administrator, then unplug and reconnect the reader. Its light should glow when it is ready. |
| **HID Authentication Device Client** (optional, required for fingerprint attendance) | Windows x64, administrator rights for installation | **HID Authentication Device Client 5.2.0.50** (provides the HID Authentication Device Service that Glamzone talks to) | From HID only: HID driver list <https://www.hidglobal.com/drivers> (search "Authentication Device Client"); HID's install instructions: <https://docs.hidglobal.com/auth-user/docs/ssp/download-authdevice-client.htm>. Check the file's SHA-256 against `docs/fingerprint-attendance.md` §9. | **Not included with Glamzone**: HID's licence (On-Premise Software EULA) does not allow redistribution. **The client must download and install it themselves and accept HID's licence terms.** Install as administrator and restart if asked. Check that Windows Services lists **"HID Authentication Device Service"** as Running. **Before using it in the salon, get HID's written confirmation** (see `SECURITY-AND-LICENSING-REPORT.md` §4.1). |
| **Gmail account for the salon** | A dedicated Gmail account with **2-Step Verification on** | A **Google App Password** (16 letters) | Google Account → Security → 2-Step Verification → **App passwords** (<https://myaccount.google.com/apppasswords>) | Enter the address and App Password only on Glamzone's first-run screen (or Settings → Account recovery). Never use the account's normal password. Verification and reset emails may land in **Spam**: mark them "Not spam". |
| Other runtimes or Windows components | — | **None** | — | Glamzone bundles its own Chromium, Node.js, database engine and the Java runtime used by the fingerprint matcher. No WebView2, .NET or Java installation is needed. |

## 3. Installation order

1. **Windows:** update Windows; create or confirm the salon's Windows user with a password.
2. **Receipt printer:** connect, install the POS-80-Series driver if needed, print a Windows test page.
3. **Barcode scanner:** connect and test in Notepad.
4. **Fingerprint reader (only if attendance will be used):** install the HID Non-WBF driver → connect the reader → install the HID Authentication Device Client → restart → check the HID service is running.
5. **Glamzone:** run `Glamzone Salon Manager Setup 1.0.0.exe` and complete the first-run setup (Gmail account, owner account, recovery key). See `INSTALLATION-GUIDE.md`.
6. **Glamzone settings:** receipt printer (POS-80-Series, 72 mm), attendance (fingerprint reader), backup USB folder.
7. **Checks:** run the checks in section 4.

## 4. How to check each device works with Glamzone

| Device | Check | Expected result |
|---|---|---|
| Printer | Settings → Receipt printer → **Test print** (short, then long) | A 72 mm receipt with the Glamzone logo, prices and a clean cut. Procedure and acceptance table: `HARDWARE-TEST-PROCEDURES.md` P1–P18 (slant checks S1–S6). |
| Scanner | Scan a known product on Dashboard, Inventory and Customer Visits; scan an unknown code | Known: the product pop-up with stock and actions. Unknown: "not found". Procedures B1–B24. |
| Fingerprint reader | Settings → Attendance & reception: status **Ready**; enrol a consenting employee; check in and out on the sign-in screen | "Welcome" on check-in, "See you tomorrow" on check-out. Procedures F1–F12. **Fingerprint attendance must not go live before the G2 validation and HID's confirmation.** |
| Email | Settings → Account recovery → **Send test email** | The test email arrives (check Spam). |
| Backup | Backup & Restore → Choose USB folder… → **Back up now** | "Last good backup" and "Last USB backup" both show today. |

## 5. Licensing reminders

- Glamzone's own open-source components and their licences are listed in `THIRD-PARTY-NOTICES.md` (installed with the program).
- **HID software is never bundled** with Glamzone. The salon downloads it from HID and accepts HID's terms directly.
- Printer driver: from the printer manufacturer, under its own terms.

Sources checked on 23 Nov 2026: [HID DigitalPersona 4500 Non-WBF Driver](https://www.hidglobal.com/media/7061), [HID Drivers & Downloads](https://www.hidglobal.com/drivers), [HID: Download and Install the HID Authentication Device Client](https://docs.hidglobal.com/auth-user/docs/ssp/download-authdevice-client.htm), [HID: Installing the HID Authentication Device Client (needs administrator rights)](https://docs.hidglobal.com/digitalpersona-v4.4.0/ad/deploy/install-adc.htm). Hoin's download page (hoinprinter.com/en/download) is cited by Hoin's printer manuals; we could not open it ourselves.
