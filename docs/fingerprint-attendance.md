# Fingerprint Attendance: technical documentation

This is the reference for Glamzone's fingerprint attendance module: design, settings, operation, validation results and limitations.

| | |
|---|---|
| **Status (22 Nov 2026)** | Functionally complete. Real-reader test passed (15/15). **G2 and the overnight display-off test are pending.** The match threshold, impression count and agreement are **provisional**. |
| **Related documents** | `docs/attendance-validation-protocols.md` (G2 and overnight protocols); `docs/production-readiness.md` (readiness report, HID licence, installer, hardware); `THIRD-PARTY-NOTICES.md` |
| **Rule** | Do not enrol the salon's real staff until G2 passes and the open items in the readiness report are closed. |

**Changing the image resolution or the matcher version makes every stored fingerprint template unusable.** Every employee would then have to enrol again. Never change either without re-validating.

## 1. Hardware and capture

- **Reader:** HID DigitalPersona U.are.U 4500 (USB).
  - Driver: "HID DigitalPersona 4500 Drivers" 4.1.1.221, the legacy (non-WBF) driver.
  - Client software: "HID Authentication Device Client" 5.2.0.50, which provides `DPAgent.exe`.
  - Both are installed from HID and are **not** bundled with Glamzone.
- **Capture:** HID's official browser libraries run inside Glamzone's window:
  - `@digitalpersona/fingerprint` 1.0.0;
  - `@digitalpersona/websdk` 1.1.0.
- **Focus rule (enforced by HID's Agent):**
  - The reader delivers fingerprints only while Glamzone's window has focus.
  - When another window is in front, or Glamzone is minimized, scanning pauses. It resumes on its own when Glamzone is in front again.
  - There is no setting to change this.

## 2. Image resolution: 700 ppi

- The 4500 sensor is 512 dpi.
- HID's capture pipeline delivers every image **resampled to 700 ppi, 500 × 550 pixels, 8-bit grey**. This was measured on the real reader, and HID's own metadata confirms it:
  - **Raw sample header:** `iXdpi 700`, `iYdpi 700`, `iWidth 500`, `iHeight 550`;
  - **WSQ sample, NIST comment:** `PPI 700`.
- The PNG sample's "96 dpi" tag is a placeholder and is ignored.
- **The matcher is always called with 700.**
- Glamzone uses the lossless PNG sample, never the lossy WSQ.

## 3. Matching

- **Engine:** SourceAFIS for Java **3.18.1, pinned**.
  - It runs in a separate helper process (`resources/biometrics`) with a bundled minimal Java runtime (Eclipse Temurin 21).
  - It talks only to Glamzone's main process, through stdin/stdout. It has no network access and writes no files.
- **Identification:** one-to-many. A scan is compared with every enrolled finger, and the best-scoring employee is accepted only if the score reaches the **match threshold**.
- **Threshold: 40, provisional.**
  - It is configurable by the Super Admin and can never be set below 40.
  - The production value is set from the combined validation results (gates G1 and G2).
- **Enrolment quality:**
  - Each finger is enrolled from several impressions, which must agree with each other.
  - Provisional rule: 3 impressions, each pair scoring **60 or more**.
  - Both the impression count and the minimum score are configurable until G2 compares 3 against 4 impressions.
- **Upgrades:**
  - SourceAFIS templates are **not** compatible between versions.
  - Images are never stored, so templates cannot be rebuilt.
  - A matcher upgrade therefore means every employee enrols again. Glamzone shows who still needs to.

### Validation so far (700 ppi, 3 volunteers × 2 fingers, 66 guided trials)

| Measure | Result |
|---|---|
| Scan vs a **different** person | 0 errors; highest score 19.8 over 132 comparisons |
| Different-person template pairs | Highest score 14.6 over 108 pairs |
| Genuine scans | 39/42 identified at threshold 40 |
| Poor placements | 11/12 identified |
| Non-enrolled finger vs the **same** person's enrolled finger | 2 matches (scores 65 and 83) |

### G1 re-test (2026-11-18, same three volunteers)

| Check | Result |
|---|---|
| The three suspect non-enrolled fingers, 5 scans each | **15/15 correctly refused** (highest score 27.9) |
| Control scans of enrolled fingers | 5/6 matched |

**Conclusion:**

- The re-test refused all three suspect fingers, which points to finger mix-ups during the first session rather than matcher errors. This is likely but **not proven**: the original scans cannot be repeated exactly.
- **Abubakar's original anomaly is UNRESOLVED.** His non-enrolled right middle scored 83.1 against his own enrolled finger in the first session. He is not available for further testing, so this result has not been reproduced or explained by him. The replacement volunteer's test (below) does not resolve it.
- Across all 89 labelled 700-ppi scans, a scan was never matched to a different person (highest score 19.8).
- The one control failure was Rafay's right index (scores 40.6, then 11.2). Its enrolment impressions agreed with each other at only about 42. A minimum agreement rule (provisionally 60) would have refused that enrolment and asked for the finger to be placed again.
- **Enrolment quality is therefore enforced, and still to be tuned in G2:**
  - every pair of enrolment impressions must reach the configured minimum agreement;
  - the confirming test scan must match.

### G1 replacement retest (Rafay + Volunteer C) — DONE 2026-11-22 (attempt 3)

**File:** `g1-replacement-validation-2026-11-21T19-42-45-021Z.json`, scans 55–76.
- Scans 51–54 were unlabelled pre-checks and are not counted.
- The two `validation-…T19-42-2*.json` files saved at the same moment are duplicate copies of the same session.
- Each saved file also holds every earlier scan from the same open session, so the files overlap. Only scans 55–76 are counted, once.
- The index is in `Fingerprint-Step0/results/CANONICAL-RESULTS.md`.

**Gallery:** 3 people (Nazar, Rafay, Volunteer C), each with right index and right thumb, 4 impressions per finger.
**Settings:** threshold 40 (provisional, unchanged), 700 ppi.

**Labels check:** every genuine scan matched the prompted person *and* the prompted finger. This confirms the labels matched the fingers actually scanned.

**Rafay** (reported separately)

| Scans | Result | Scores |
|---|---|---|
| Right ring, NOT ENROLLED, 5 scans | **5/5 refused, 0 false matches** | Best score per scan (4 impressions): 8.6, 19.1, 12.4, 20.5, 7.0. Highest 20.5, against Rafay's own fingers. Highest with 3 impressions: 19.1, against Nazar. |
| Right index (enrolled), 3 genuine scans | **3/3 matched, 0 false rejections** | 121.6, 118.5, 155.1 |
| Right thumb (enrolled), 3 genuine scans | **3/3 matched, 0 false rejections** | 125.8, 69.3, 93.3 |

Note: Rafay's right-thumb enrolment had a 4th-impression agreement of 59.2, just under the provisional 60 rule. In Glamzone that enrolment would have been refused and redone.

**Volunteer C** (replacement for Abubakar; reported separately)

| Scans | Result | Scores |
|---|---|---|
| Right middle, NOT ENROLLED, 5 scans | **5/5 refused, 0 false matches** | Best score per scan: 6.5, 17.4, 20.5, 29.7, 13.7. Highest 29.7, against Volunteer C's own fingers. |
| Right index (enrolled), 3 genuine scans | **3/3 matched, 0 false rejections** | 162.1, 179.7, 170.6 |
| Right thumb (enrolled), 3 genuine scans | **3/3 matched, 0 false rejections** | 148.4, 166.6, 198.9 |

**Scope of these results:**
- **Sample:** 2 people, 10 not-enrolled scans and 12 genuine scans.
- **Not G2:** this is separate from G2 and not counted towards it.
- **Threshold:** unchanged.
- **Abubakar:** Volunteer C's result does **not** reproduce or resolve Abubakar's anomaly, which stays unresolved.

#### Procedure

- Original Step 0 procedure at 700 ppi, using the tool's section 7 ("G1 replacement retest").
- Reference fingers enrolled: right index and right thumb. The test fingers (Rafay's right ring, Volunteer C's right middle) were never enrolled; the tool refuses an enrolled finger as the test finger.
- 4 enrolment impressions per finger, scored with both 3 and 4 impressions.
- Each finger is scanned in its own block behind a "Continue" pause: 3 genuine scans per enrolled finger, then the 5 test-finger scans.
- Every score and the closest person are recorded per person.

#### Earlier invalid attempts (2026-11-22, not counted, files kept)

- **Attempt 1** (`…T19-25-02-855Z.json`): incomplete. Rafay made 1 of 5 test scans; Volunteer C made none.
- **Attempt 2** (`…T19-33-11-088Z.json`): the labels were out of step with the fingers actually scanned. The test finger was scanned first and the enrolled fingers afterwards, the reverse of the prompts, which then alternated between thumb and index on every scan.
- **Fix in the tool:** finger blocks with a "Continue" pause; scans made during a pause are not counted; the labelling buttons are locked during a run.

### G2 — PENDING

G2 needs at least two additional volunteers, still to be arranged. It will:
- compare 3 versus 4 impressions;
- finalise the threshold and the minimum agreement.

**No zero false-accept rate is claimed.** The production threshold is set only after G2 (more volunteers).

## 4. Storage of fingerprint data

- **No fingerprint images are ever stored**, anywhere.
- **Templates** (SourceAFIS feature data) are kept in a separate local file, `data/fingerprint-templates.json`, **outside the database**.
- **Encryption:** each enrolled finger is encrypted with its own random AES-256-GCM key. That key is protected by Windows (DPAPI, via Electron safeStorage) for the signed-in Windows user on this computer.
- **What the database holds:** only who is enrolled, which finger, when, consent, and an opaque reference. It never holds the template.
- **Removing a finger** deletes its encrypted template **and** its key.
- **Who can see templates:** they never reach the screen, the Activity Log, CSV exports or ordinary backups.

## 5. Backups and restoring onto another computer

- Ordinary backups contain **only the database**. They hold attendance records, schedules, enrolment details and consent, but **no fingerprint templates**.
- **Restoring on the same computer:** fingerprints keep working, because the template file is still there and the restored enrolment records still point to it.
  - **A removed fingerprint never comes back.** Removal deletes the template and its key immediately, so restoring an older backup that still lists that finger shows it as "Needs re-enrolment".
  - **Fingers enrolled after the backup was made** are kept on this computer as "leftover" templates. They are not deleted automatically, so restoring the newer backup later still works.
  - The Super Admin can delete leftovers at any time with "Remove leftover fingerprints"; the action is logged.
- **Restoring onto another computer, or after reinstalling Windows:**
  - The template file is missing, or can't be opened, because the Windows protection belongs to the old computer.
  - The affected enrolments are shown as **"Needs re-enrolment on this computer"**. Each employee must enrol again before they can punch.
  - All attendance history is kept.
- Copying the template file to another computer does **not** work. It is deliberately tied to the original computer's Windows protection.

## 6. Spoofing (fake fingerprints)

- **The system is not guaranteed to be spoof-proof.**
- HID's datasheet lists "Counterfeit finger rejection" and "Latent print rejection" for the 4500. No method, test standard or certification is published, and Glamzone has not independently tested these claims.
- SourceAFIS has no liveness detection.
- If the reader reports `FakeFinger` or `NotAFinger`, the punch is refused and logged.
- Mitigations:
  - keep the reader visible at reception;
  - the Activity Log and the correction history are kept;
  - attendance never unlocks money or Glamzone access.

## 7. Reception mode

- After a **manual** Windows sign-in, Glamzone starts automatically (if enabled), maximized, on the sign-in screen with the attendance panel.
- Scanning works whether nobody, an Admin, or the Super Admin is signed in, as long as Glamzone is in front.
- **Paused state:** when Glamzone is not in front, it shows "Scanner paused" and the taskbar button flashes. Glamzone never forces itself above other windows.
- **Sleep:** Windows is kept from sleeping while attendance is active.
- **The screen stays on.** Display-off operation stays disabled until the extended overnight test passes; if that test fails, the screen-on setting remains.
- **Windows settings to check:** a locked screen stops all scanning, so screensaver lock and "sign in after the display turns off" should be turned off.

### Real-reader test inside Glamzone (2026-11-22, DigitalPersona 4500)

- **Setup:** a throwaway test copy with temporary test employees (Test Volunteer A = Rafay, Test Volunteer B = Nazar), made-up test CNICs and recorded consent.
- **Volunteers only:** no salon staff were enrolled.
- **Cleanup:** the test copy, including its encrypted templates, was deleted afterwards.
- **Results:** all 15 checklist steps passed. Every result was checked against the stored records.

| Area | Result |
|---|---|
| Consent and enrolment | 4 fingers enrolled; agreement 93–176; test scans 123–216 |
| Mismatched impressions refused | Refused (scores 0–4, below 60); a cancelled enrolment stored nothing |
| Check-in and check-out | 11 records; each matches its overlay exactly |
| Repeat scans | All shown "Already recorded", including from the other enrolled finger; none stored |
| Unknown finger and removed finger | "Not recognised"; nothing stored |
| Overlays | 19 overlays: 11 check-in/out, 6 "Already recorded", 2 "Not recognised". Name, action, Pakistan time and date all correct |
| No sign-in | Attendance works; reports refused ("Please sign in") |
| Admin | Today view only (4 columns); 9 restricted actions refused by the main process |
| Window behind | "Scanner paused"; scan stored nothing; resumes when in front |
| Reader unplugged and replugged | Disconnected shown; back to Ready within about 17 s; scanning resumed |
| Activity Log | Consent, enrolment, removal, reader and unrecognised summaries logged; no individual punches |
| Close | X → tray; Quit → exits with a shutdown backup (database only, no templates) |

**Fixed during the test:** open Today and Daily views now refresh as soon as a check-in or check-out is recorded. Before the fix they refreshed only once a minute.

**Minor, not changed:** the sign-in clock shows "01:05 am" while overlays show "1:05 am". Both are correct Pakistan time; only the format differs.

**Still pending:**
- the overnight display-off test;
- G2 (two more volunteers);
- a clean-machine install test of the installer. The installer itself is built and its packaged app was smoke-tested.

## 8. Third-party components and licences

See `THIRD-PARTY-NOTICES.md`, and section 4 of `docs/production-readiness.md`.

- **Bundled components:** all of them (MIT, Apache-2.0, GPLv2 with Classpath Exception, 0BSD, public domain) allow commercial redistribution without fees. Their licence texts are shipped.
- **HID Authentication Device Client:** governed by HID's *On-Premise Software EULA (January 2023)*, which forbids redistributing it or incorporating it into another product. It is therefore **never bundled**. The salon installs it from HID's official page and accepts the EULA itself.
- **Before handover:** get written confirmation from HID or the reseller that no fee applies for use with a purchased 4500.

## 9. Installation checklist (production PC)

1. **Windows:** Windows 10 or 11, **64-bit x64** (ARM is not supported by HID).
   - Recommended: 8 GB RAM and an SSD (see the readiness report, section 6).
   - The salon PC uses a manual Windows sign-in (no automatic sign-in).
2. **Reader:** plug in the DigitalPersona 4500. Install the **HID DigitalPersona 4500 driver** from HID or Windows Update.
3. **HID Authentication Device Client 5.2.0.50:**
   - download it from HID's official page;
   - check its SHA-256 (EXE `c5268289…e977a`);
   - install it and accept HID's EULA;
   - confirm the "HID Authentication Device Service" is running.
4. **Glamzone:** run `Glamzone Salon Manager Setup <version>.exe`. It installs per user with no administrator rights.
   - Because the installer is unsigned, SmartScreen asks once: choose *More info → Run anyway*.
5. **First run:**
   - create the Super Admin and store the recovery key safely;
   - Settings → Attendance: turn **Fingerprint attendance** on;
   - check the scanner status shows **"Ready — place your finger"**.
6. **Windows power and lock settings:**
   - screen saver: none;
   - "Require sign-in after being away": Never;
   - keep "Allow display off" **off** until the overnight test passes.
7. **Settings → Attendance:** set the working-day start, grace minutes and work schedules. Leave threshold, impressions and agreement at their provisional values until G2 decides them.
8. **Before enrolling anyone:** record each employee's consent in Attendance → Fingerprints, then enrol (one or two fingers each).

## 10. Architecture and data flow

**Renderer (Glamzone window):**
- `AttendanceProvider` runs one HID WebSdk connection for the whole app.
- It requests PNG samples and shows the scanner status and the confirmation overlay.
- A sample goes to the main process only while attendance is on. During enrolment, the sample goes to the enrolment screen instead.

**Main process:**
- `attendance:punch` turns the PNG into greyscale pixels (the PNG is never stored).
- It asks the **matcher helper** to extract a template and identify it against the in-memory gallery.
- It applies the rules: working day, duplicate window, check-in or check-out. It then stores one punch row and returns the name, action and time.
- The confirmation time shown is the stored Pakistan time.

**Matcher helper:**
- A separate Java process (SourceAFIS 3.18.1, bundled Temurin runtime, `-Xmx256m`).
- It talks JSON over stdin/stdout, has no network access and writes no files.
- Glamzone starts it shortly after start-up and reloads its gallery from the encrypted template store.

**Template store:** `data/fingerprint-templates.json`, holding one AES-256-GCM entry per finger. Each key is protected by DPAPI through Electron safeStorage.

**Database (`glamzone.db`):** holds consent, enrolment metadata (finger, quality scores, opaque reference), punches, corrections, schedules and settings.

**Reception mode (`src/main/reception.js`):** active only while attendance is on. It handles:
- the sleep blocker;
- start with Windows;
- maximising the window;
- the tray;
- single instance;
- flashing the taskbar button while paused.

## 11. Permissions (enforced in the main process)

| Action | Super Admin | Admin | Not signed in |
|---|---|---|---|
| Punch (scan to check in or out) | ✅ | ✅ | ✅ |
| Today list (name, check-in, check-out, status) | ✅ | ✅ | ❌ |
| Daily and monthly reports, employee history, CSV export | ✅ | ❌ | ❌ |
| Corrections (mandatory reason) and work schedules | ✅ | ❌ | ❌ |
| Consent, enrolment, removal, leftover clean-up | ✅ | ❌ | ❌ |
| Attendance settings | ✅ | ❌ | ❌ |

Refused attempts are logged as "Access refused". Individual punches are not logged in the Activity Log. Unrecognised scans are logged as summaries.

## 12. Settings reference (Settings → Attendance)

| Setting | Default | Allowed | Notes |
|---|---|---|---|
| Fingerprint attendance | Off | On/Off | Turning it on also activates reception mode. |
| Working day starts at | 04:00 | HH:MM | Scans before this time count for the previous working day. |
| Late after (grace minutes) | 10 | 0–120 | Measured from the schedule's start time. Days off never count as late. |
| Ignore repeat scans within (seconds) | 120 | 30–600 | Applies per person, across all of that person's fingers. |
| Show confirmation for (seconds) | 5 | 2–15 | |
| Match threshold | **40 (provisional)** | 40–200 | Never below 40. Decided by G2. |
| Enrolment impressions | **3 (provisional)** | 3 or 4 | Decided by G2. |
| Enrolment minimum agreement | **60 (provisional)** | 40–200 | Decided by G2. |
| Start Glamzone with Windows | Off | On/Off | Per-user Run entry with `--reception` |
| Close button keeps Glamzone in the tray | On | On/Off | Quit from the tray menu |
| Allow the screen to turn off | Off | On/Off | Leave off until the overnight test passes. |

## 13. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "Scanner paused" | Glamzone isn't the window in front (HID only delivers scans to the window in front). | Click Glamzone. |
| "Reader disconnected" | USB unplugged, or the hub lost power | Reconnect it. Glamzone resumes on its own within about 10–20 s. |
| Status never becomes Ready | HID Device Client not installed, or its service stopped | Install it, or start the "HID Authentication Device Service". |
| "Fingerprint not recognised" for an enrolled person | Wrong finger, poor placement, or a weak enrolment | Place the enrolled finger flat and centred. If it keeps failing, remove that finger and enrol it again. |
| "Needs re-enrolment on this computer" | Database restored onto another PC, or Windows reinstalled | Enrol again. Attendance history is kept. |
| A person forgot to scan | — | Super Admin correction, with a mandatory reason |

## 14. Known limitations

1. **Foreground only.** Scans are captured only while Glamzone is the window in front. This is an HID Agent rule and can't be changed.
2. **Not spoof-proof.** There is no liveness detection, and HID's "fake finger rejection" claim is unverified.
3. **Provisional matching settings** until G2. The validation samples are small, so no zero false-match rate is claimed.
4. **Abubakar's G1 anomaly is unresolved.** His non-enrolled right middle scored 83.1 against his own finger in the first session.
5. **Screen stays on** until the overnight display-off test passes. Whether a scan wakes a dark screen is untested.
6. **Templates are tied to this PC's Windows account.** After moving to another PC, everyone enrols again. Backups never contain templates.
7. **A matcher upgrade needs re-enrolment** (templates are version-specific).
8. **4 GB RAM** leaves little headroom. 8 GB is recommended.
9. **Unsigned installer:** Windows shows a one-time SmartScreen warning.
10. **Times come from the PC clock** (Pakistan time). A wrong PC clock gives wrong times.
11. **Cosmetic:** the sign-in clock shows "01:05 am" while overlays show "1:05 am".

## 15. Validation status summary

| Gate or test | Result |
|---|---|
| Original Step 0 validation (3 volunteers) | 0 different-person errors (highest 19.8); 2 same-person anomalies, later attributed to likely finger mix-ups |
| G1 re-test | 15/15 suspect fingers refused |
| G1 replacement (Rafay, Sharjeel) | **Accepted:** 10/10 not-enrolled scans refused; 12/12 genuine scans identified |
| Real-reader test in Glamzone | **15/15 steps passed** |
| G2 | **Pending:** protocol in `docs/attendance-validation-protocols.md` |
| Overnight display-off | **Pending:** same document |
| Clean-machine installer test | **Pending** |
