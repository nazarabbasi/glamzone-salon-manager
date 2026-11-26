# Installation guide: Glamzone Salon Manager

**For:** the person installing Glamzone on the salon PC (Nazar or a technician).
**Installer:** `E:\Glamzone\Builds\dist\Glamzone Salon Manager Setup 1.0.0.exe` (about 175 MB, Windows x64), SHA-256 `331E85962D91877FA84A32C3A6AAA4B2F71CF9C3D0462E071A75A0CA1BD3D0CC`.
**Drivers and devices:** see `CLIENT-HARDWARE-CHECKLIST.md` for what to install, in which order, and where to download it.

## 1. Before you start

Have these ready:

| Item | Why |
|---|---|
| The salon PC: Windows 10 or 11, **64-bit x64**, 8 GB RAM recommended, with a **Windows password** on the account Glamzone will run under | Glamzone runs per Windows user; the data is protected by that account |
| The **owner's email address** (for password resets) | Needed during first-run setup |
| A **Gmail account for the salon** (for example `glamzone.salon@gmail.com`) with **2-Step Verification on**, and a **Google App Password** for it | Glamzone sends verification and reset emails through it. Create the App Password at Google Account → Security → 2-Step Verification → App passwords. **Never use the account's normal password.** |
| Internet connection during setup | Only for sending the verification email; Glamzone otherwise works offline |
| A USB drive for backups (recommended) | A copy of every backup away from the PC |
| Printer, barcode scanner and fingerprint reader | Optional; see sections 4–6 |
| **HID's written confirmation** of the Device Client terms (fingerprint attendance only) | See `SECURITY-AND-LICENSING-REPORT.md` §4.1 |

## 2. Install Glamzone

1. Copy the installer to the salon PC and double-click it.
2. The installer is not code-signed, so Windows SmartScreen may say "Windows protected your PC". Click **More info → Run anyway**. This happens once.
3. Installation is automatic: per user, no administrator rights needed. It installs to `%LOCALAPPDATA%\Programs\glamzone-inv-management\` and adds **Start menu** and **desktop** shortcuts named "Glamzone Salon Manager".
4. Glamzone starts. You will see the ivory splash with the Glamzone logo, then the first-run setup.

Where the salon's data lives: `%APPDATA%\Glamzone Salon Manager\` (database in `data\`, backups in `backups\`). Uninstalling Glamzone **does not** delete this folder.

## 3. First-run setup (Super Admin)

1. **Connect the sending Gmail account:** enter the Gmail address and the 16-letter App Password (spaces are fine). Glamzone signs in to Gmail to check it before saving. If it says the App Password was not accepted, create a new one at Google.
2. **Owner details:** full name, username, password (at least 8 characters, with at least one letter and one number, and not containing the username; longer is better), and **your own email** for password resets.
3. A six-digit **verification code** is emailed to that address. Enter it. (Not there? Check spam, wait a minute, or press "Send a new code".) The owner account is created only after the code is entered.
4. **Recovery key:** shown **once**. Do all three:
   - **Save as PDF** (branded A4) to a USB stick that is kept safe, **and**
   - **Print** it (Windows print dialog) and lock the paper away, **and**
   - tick "I have stored my recovery key somewhere safe and private".

   The recovery key is the only way back in if the password and the email are both lost, and it is needed to read employees' CNICs on another computer after a restore. Glamzone never stores it in readable form.
5. Continue to Glamzone.

## 4. Receipt printer (Hoin SP-90A)

1. Connect the printer by USB and switch it on; Windows installs it as **POS-80-Series** (install the manufacturer's driver if it does not appear).
2. Load an 80 mm roll **straight**: roll flat in the holder, 80 mm guide position, paper pulled out straight, cover latched on both sides.
3. Glamzone → **Settings → Receipt printer**: choose **POS-80-Series**, width **72 mm**. Keep "Print the Glamzone logo on receipts", "Print item prices on receipts" and "Print automatically" on (the owner may change them later). Check the salon name, address, phone, WhatsApp and footer.
4. Press **Print test receipt**, then **Print long test receipt**. Check them as in `HARDWARE-TEST-PROCEDURES.md` part 1.

## 5. Barcode scanner

1. Set the scanner to **USB HID keyboard** mode with **Enter** after each code (scanner manual).
2. Plug it in. Glamzone → **Settings → Barcode scanner**: switch it **on** and scan a product in the test area.

## 6. Fingerprint attendance (DigitalPersona 4500): only after G2 and HID's confirmation

1. Plug in the reader; install the **HID DigitalPersona 4500 driver** (HID or Windows Update).
2. Download the **HID Authentication Device Client 5.2.0.50** from HID's official page, check its SHA-256 (`c5268289…e977a`, see `docs/fingerprint-attendance.md` §9), install it and accept HID's EULA. Confirm the "HID Authentication Device Service" is running.
3. Glamzone → **Settings → Attendance**: switch **Fingerprint attendance** on. The status should read "Ready — place your finger". Set the working-day start, grace minutes, overtime start and work schedules. **Do not change** the threshold, impressions or agreement: they are decided only by G2.
4. Windows: screen saver **None**; "Require sign-in after being away" **Never**; leave "Allow display off" off.
5. Before enrolling an employee: record their consent (Attendance → Fingerprints), then enrol one or two fingers.

## 7. Backups (do this on day one)

1. Glamzone → **Backup & Restore → Choose USB folder…**: pick a folder on the USB drive. Glamzone copies every backup there and finds the drive again if its letter changes.
2. Press **Back up now** and check both "Last good backup" and "Last USB backup" show today.
3. Read `BACKUP-AND-RECOVERY-GUIDE.md`.

## 8. Final checks after installation

| # | Check | Done |
|---|---|---|
| 1 | Sign out and sign in again as the owner | |
| 2 | **Forgot password? Reset by email**: a reset email arrives (then cancel, or complete it with a new password) | |
| 3 | Create the Admin (front desk) account in Staff & Accounts; sign in as Admin and change the temporary password | |
| 4 | Admin cannot open Finance, Visualise, Settings, Backup & Restore or the Activity Log ("This page is for the salon owner") | |
| 5 | Test receipt prints correctly (logo, 72 mm, straight) | |
| 6 | Scanner opens the product pop-up on the Dashboard | |
| 7 | Backup made to the PC and to the USB drive | |
| 8 | Recovery key PDF saved and printed copy stored | |

## 9. Updating Glamzone later

Run the newer installer; it replaces the program and keeps the data. Glamzone makes a backup before upgrading the database, and another on the first start after the update. Tested: a silent upgrade over the earlier build replaced every program file, kept the data, and the app opened normally.

## 10. Uninstalling

Windows Settings → Apps → Glamzone Salon Manager → Uninstall. The program and shortcuts are removed; **the data folder `%APPDATA%\Glamzone Salon Manager` is kept** (tested). Delete it by hand only if the salon's data really must go, and only after making a USB backup.

## Test installation (for testers only)

To try an installed copy without touching the salon's data, start it with a separate data folder:

```text
"%LOCALAPPDATA%\Programs\glamzone-inv-management\Glamzone Salon Manager.exe" --user-data-dir=E:\Glamzone\TestData\install-trial
```

Note: an installed copy registers itself for `glamzone://` links when it starts. Reset emails no longer contain such a link (Gmail disables them); only links from older emails use it.
