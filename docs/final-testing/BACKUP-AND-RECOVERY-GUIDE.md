# Backup and recovery guide

**For:** the salon owner (Super Admin). Only the Super Admin can make, check or restore backups.

## 1. What Glamzone backs up, and what it does not

| Included in every backup | **Not** in backups (kept only on this PC) |
|---|---|
| Customers, visits, bills, payments, receipts, discounts | Fingerprint templates (employees re-enrol on a new PC) |
| Services, staff, accounts and passwords (as hashes) | The Gmail App Password (enter it again on a new PC) |
| Inventory, stock history, deliveries, expenses | The Windows-protected copy of the CNIC key (unlock with the recovery key on a new PC) |
| Attendance records, schedules, enrolment details, consent | Printer choice and backup-drive settings (they belong to the PC) |
| Settings and the Activity Log | |
| Employees' CNICs (encrypted) | |

**Backups contain customer and business information.** Keep the USB backup drive locked away and never share it.

## 2. When backups happen

- **Automatically:** at the first start each day, and whenever Glamzone is closed normally.
- **Safety backups:** before a restore, before a database upgrade, and at the first start after installing an update.
- **By hand:** Backup & Restore → **Back up now** (do this before anything unusual, for example before restoring or moving PCs).

Every backup is checked (checksum and a full database check) before it counts as good.

**Where they go:**
- always to this PC (`%APPDATA%\Glamzone Salon Manager\backups`);
- **and** to the USB folder you chose (Backup & Restore → **Choose USB folder…**). Glamzone finds the drive again if Windows gives it another letter. If the drive is not plugged in, backups still go to the PC and Glamzone tells you.

**Reminders:** Glamzone warns when there has been no backup for 3 days, or no USB backup for 7 days.

**Clean-up:** per location, Glamzone keeps the newest automatic backup of each of the last 14 days, 8 weeks and 12 months. It only removes automatic backups, only after a newer one has passed its checks, never the newest good one, and never one you restored in the last 30 days. Backups made with "Back up now" are never removed. There is no delete button.

## 3. Your routine

| When | What |
|---|---|
| Every day | Nothing: Glamzone backs up at start-up and closing. Close Glamzone properly at the end of the day (do not just switch the PC off). |
| Every week | Plug in the USB drive, open Backup & Restore and check "Last USB backup" is recent. Then put the drive away. |
| Every month | Press **Check USB** on the newest backup (the Check column). |
| Before an update, a restore or moving PCs | **Back up now**, with the USB drive plugged in. |

## 4. Restoring a backup (same PC)

Use this when data was entered wrongly on a large scale or the database is damaged. **Everything entered after the backup's time will be gone**, including payments, so choose the newest good backup from before the problem.

1. Backup & Restore → find the backup → **Restore this backup** (or **Restore from a file…** for a backup on the USB drive).
2. Glamzone checks it first. A damaged, foreign, unknown or newer-version file is refused before anything changes.
3. Read the summary (date, Glamzone version, counts). An older backup is upgraded after restoring.
4. Enter your password and type **RESTORE**.
5. Glamzone makes a safety backup of the current data, then replaces it. **Do not close Glamzone while it says "Restoring…".**
6. Everyone is signed out. User accounts and passwords return to their state on the backup's date.

If anything fails during the restore, Glamzone puts the previous data back automatically. If the power goes off during a restore, the previous data is put back at the next start.

## 5. Moving to a new PC, or after reinstalling Windows

1. Make a **Back up now** onto the USB drive on the old PC, if it still works.
2. On the new PC, install Glamzone (see `INSTALLATION-GUIDE.md`) and complete the first-run setup: connect the Gmail account and create a temporary owner account. It will be replaced by the restore.
3. Backup & Restore → **Restore from a file…** → choose the backup on the USB drive.
4. Because it comes from another installation, tick "I understand this backup came from another installation and want to restore it", then enter the password and type **RESTORE**.
5. After the restore, sign in with **your original owner username and password** (from the backup).
6. **CNICs:** the CNIC section shows "CNIC access is locked on this computer". Unlock it with your **recovery key**: either your current one, or the one that was in use when the backup was made.
7. **Fingerprints:** each employee shows "Needs re-enrolment on this computer". Re-enrol them (consent is kept). Attendance history is kept.
8. **Printer, scanner, USB backup folder:** set them again in Settings and Backup & Restore.
9. **Gmail:** the sending account from step 2 stays. To change it: Settings → Account recovery → Sending account (Gmail) (needs your Glamzone password).

## 6. If you are locked out

| Situation | What to do |
|---|---|
| Owner forgot the password | Sign-in screen → **Forgot password? Reset by email**. A six-digit code is emailed; type it on the salon computer. It works once, for 20 minutes. The reset changes only the password. |
| Email not arriving / no internet | Sign-in screen → **Use recovery key**. Enter the recovery key and a new password. The key works once; Glamzone then shows a **new** recovery key. Store it like the first one. |
| Account locked after 5 wrong passwords | Wait 15 minutes, or use the recovery key. |
| Admin (front desk) forgot the password | The owner resets it in Staff & Accounts; the Admin gets a temporary password and must change it at the next sign-in. |
| Recovery key lost (but you can still sign in) | Settings → Account recovery → **Create new recovery key** (needs your password). The old one stops working. Store the new one safely at once. |

**The recovery key is never shown again after it is created.** Glamzone stores only a check value, never the key.

## 7. Checking a backup

Backup & Restore → **Check** (or **Check PC** / **Check USB**) checks a backup's checksum and opens it read-only for a full database check. A backup that fails is marked "not usable" and is never used for a restore. To check your recovery process for real, restore a backup on a **spare PC** (section 5). Never test restores on the salon PC during business.
