# Attendance validation protocols: G2 and overnight display-off

Both tests are still **pending**. They use volunteers only, never the salon's real staff.

Until G2 is finished, these settings stay **provisional**:
- match threshold: 40;
- enrolment impressions: 3;
- minimum agreement: 60.

The pass/fail rules below are fixed **before** testing, so the results cannot steer the rules.

---

## Part A: G2, the extended fingerprint validation

### A1. Purpose

1. Measure false matches and false rejections on **two new volunteers** with the real DigitalPersona 4500.
2. Compare **3 against 4 enrolment impressions** using the *same* scans. The tool enrols 4 impressions and scores every scan twice: once against the first 3 impressions, once against all 4.
3. Decide the production values of the **match threshold**, **impression count** and **minimum agreement**.

### A2. What G2 is not

- The G1 replacement retest (Rafay and Sharjeel) does **not** count towards G2.
- G2 does **not** reproduce or resolve Abubakar's anomaly, which stays recorded as unresolved.
- G2 is a small sample. It cannot prove a false-match rate (see A8).

### A3. People and setup

| Item | Requirement |
|---|---|
| Volunteers | **2 new adults** ("Volunteer D", "Volunteer E"). Not salon staff. Verbal consent noted in the session notes. Only scores and labels are saved; no images and no templates. |
| Gallery (people enrolled) | The 2 new volunteers. **Recommended:** also enrol Nazar, Rafay and Sharjeel (right index and right thumb only) as extra "other people" in the gallery. This adds impostor comparisons at no extra test-finger cost. |
| Tool | Step 0 tool, **section 6 "Guided validation (G2)"**. It runs one finger per block, each behind a "Continue" pause, and saves as `results/g2-validation-….json`. |
| Reader | DigitalPersona 4500 on this PC, HID Device Client 5.2.0.50, image resolution 700 ppi (fixed). |
| Environment | Glamzone and any other app using the reader **closed**. Step 0 window in front. Reader on a flat surface. Clean, dry fingers. |
| Operator | Nazar reads every prompt aloud and watches the finger. One person's hand near the reader at a time. |

### A4. Exact procedure

**1. Enrolment** (section 1), for each person in the gallery:
- Enrol **Right index** and **Right thumb**, 4 impressions each.
- Lift the finger completely between impressions, and shift it slightly each time so the whole pad is covered.
- If the tool asks for an impression again, repeat it. Don't restart the enrolment.

**2. Guided scans** (section 6). Set:
- Normal scans per enrolled finger = **5**
- Poor scans per enrolled finger = **2**
- Unknown fingers per person = **4**, each scanned 2 times

Then press **Start guided validation**.

**3. Order per person.** The tool runs every person in turn:

| Block | Finger | Scans |
|---|---|---|
| 1 | Right index (enrolled) | 5 normal, then 2 poor (fingertip only; off to one side) |
| 2 | Right thumb (enrolled) | 5 normal, then 2 poor |
| 3–6 | 4 fingers that are **not** enrolled: left thumb, right middle, left middle, right ring (the tool chooses these in a fixed order) | 2 each |

**4. Operator rules:**
- Read the yellow "NEXT" box aloud, check the right finger is ready, then press **Continue**. Scans made during a pause are not counted.
- **One scan per prompt.** Place, hold about 1 second, lift completely, and wait for the counter to go up. Scans should be about 3–5 seconds apart.
- A failed genuine scan is a **result**. Don't repeat it.
- Use **"Last scan was wrong — discard it"** only when the wrong finger or wrong person was scanned, and note why in the session notes.

**5. Saving:** when it says "Validation finished", press **Show analysis**, then **Save results** once.

### A5. Sample counts

| | Per volunteer | 2 new volunteers | If Nazar, Rafay and Sharjeel also run section 6 |
|---|---|---|---|
| Enrolment impressions | 8 | 16 | +24 |
| Genuine scans, normal | 10 | **20** | +30 |
| Genuine scans, poor | 4 | **8** | +12 |
| Not-enrolled scans | 8 | **16** | +24 |
| **Total scans** (excluding enrolment) | 22 | **44** | +66 |
| Other-person comparisons (gallery of 5) | — | 44 × 4 + 16 × 1 ≈ **190** | about 470 in total |

Running G2 with only the two new volunteers takes about 15 minutes per person.

### A6. Decision rules (fixed in advance)

All rules apply at threshold 40, and are evaluated **separately for 3 and for 4 impressions**.

| Decision | Rule |
|---|---|
| **G2 passes** | (1) **0 false matches**: no scan identified as the wrong person, and no not-enrolled finger accepted. (2) **At least 19 of 20 normal genuine scans** identified. Poor placements are reported, not judged. |
| **Threshold** | **Stays at 40** if G2 passes and the highest other-person or not-enrolled score is **below 35**. If any such score is 35 or more: test 45 and 50 on the saved data, and choose the lowest value that keeps a 10-point margin without dropping normal identification below 19/20. **Never below 40.** |
| **3 or 4 impressions** | Choose **4** only if it fixes **at least 2** genuine failures that 3 impressions had (normal and poor combined), with no extra false matches. Otherwise keep **3**, which means a shorter enrolment. |
| **Minimum agreement** | **Stays at 60** unless a finger enrolled with agreement 60 or more fails 2 or more of its normal scans. Then raise it to 70 and record which finger failed. A finger whose agreement is below 60 must be re-enrolled; it's never accepted. **Never below 40.** |
| **G2 fails** | Any false match, **or** fewer than 19/20 normal scans identified. Then the settings stay provisional, nothing goes to production, and the cause is investigated: check the session notes for a mix-up, then repeat with a supervised re-run. |

### A7. Report

Report each person **separately**. Show both the 3-impression and the 4-impression column for:
- genuine identified (normal and poor);
- false rejections;
- false matches;
- highest other-person and not-enrolled score;
- enrolment agreements.

Also give the sample counts from A5, and the canonical results file with its trial range, as was done for G1.

### A8. Statistical limits

- 0 false matches in about 190 comparisons only shows, with 95% confidence, that the false-match rate is **below about 1.6%** per comparison (rule of three: 3 ÷ 190).
- G2 is a **sanity check of this reader and this setup**. It is not proof of a production error rate.
- In production, safety relies on three things:
  - threshold 40, which SourceAFIS documents as about a 0.01% false-match rate;
  - the enrolment quality rules;
  - day-to-day monitoring: "Unrecognised fingerprint" summaries in the Activity Log, and owner corrections.

---

## Part B: overnight display-off test

### B1. Purpose

Find out whether reception mode can let the **screen turn off** to save power while attendance keeps working.

The setting is **"Allow display off"** under Settings → Attendance, **off by default**. Glamzone always keeps the computer itself awake. Until this test passes, the screen stays on, which is the current, safe behaviour.

### B2. What decides it

| Question | Why it matters |
|---|---|
| Does a scan get **recorded** while the screen is off? | If not, display-off must stay disabled. |
| Does the scan **wake the screen**, so the person sees the confirmation? | If the scan is recorded but the screen stays dark, staff get no feedback. The owner decides whether that is acceptable. |
| Does the PC stay awake, the reader stay connected, and Glamzone stay responsive overnight? | Reliability of an always-on reception PC |

### B3. Setup

Run it on the **client's laptop** if possible; otherwise on this PC, noting that the result is then for this PC only.

1. **Power:** charger connected, lid open.
2. **Windows settings (Settings → System → Power):**
   - screen off after **10 minutes**;
   - sleep after **30 minutes**. Left on deliberately, to show that Glamzone's sleep block works.
3. **Screen saver:** none.
4. **Sign-in after being away** (Settings → Accounts → Sign-in options): **Never**.
5. **Windows Update:** paused for the test night.
6. **App:**
   - development build on a throwaway test copy, with the watcher logging every overlay and scanner status change with timestamps (as in the 15-step test);
   - or the installed app on a test Windows account, when the overnight test is run on the client laptop.
7. **Test data:**
   - 1 test employee, e.g. Test Volunteer B (Nazar), with right index enrolled and consent recorded;
   - attendance **on**, **Allow display off ON**;
   - Glamzone in front, **signed out** (sign-in screen), which is the normal reception state.

### B4. Timeline

| Time | Action (don't touch keyboard or mouse unless told) | Record |
|---|---|---|
| T0, evening, e.g. 21:00 | Scan, which gives "Checked in". Then leave the PC alone. | Overlay visible; watcher log |
| T0 + 12 min | Confirm the **screen is off**. Scan without touching anything else. | Did the screen wake? Was the scan recorded? (Checked later in the Daily report) |
| T0 + 45 min | Scan again, screen off, nothing else touched. | Same as above |
| Overnight | Nothing. | The watcher logs any reader or status changes |
| Morning, e.g. 09:00 | **First**, scan without touching anything. **Then** wake the screen with the mouse and look at Glamzone. | Recorded? Screen woke? Glamzone in front, "Ready", responsive? |
| Morning + 5 min | Sign in as owner and open the Daily report and the Activity Log. | Every scan present with the correct Pakistan time; any reader disconnects |

**Remember the working day starts at 04:00.** The evening scans belong to the first day; the morning scan starts a new working day.

**Evidence I collect afterwards:**
- the watcher log;
- `powercfg /requests`, evening and morning, to show Glamzone's request to keep the PC awake;
- the Windows System event log, filtered for sleep, wake and shutdown events;
- Glamzone's memory, evening and morning;
- the Daily report and the Activity Log.

### B5. Pass criteria

| # | Criterion |
|---|---|
| 1 | The PC **never slept** and never restarted overnight (no sleep or restart events in the event log). |
| 2 | **Every** scan in B4 is recorded once, with the correct time. |
| 3 | The scanner status is "Ready" in the morning **without** anyone doing anything. Any overnight reader disconnect recovered on its own. |
| 4 | Glamzone is responsive in the morning, and its memory grew by less than 100 MB overnight. |
| 5 | **Screen wake:** a scan with the screen off **wakes the screen**, so the confirmation can be seen. If not, the result is reported as "recorded but not visible", and the owner decides. Recommended: keep the screen on. |

**Outcome:**
- **All 5 pass:** "Allow display off" may be offered as an option. The default stays "screen on" until the owner chooses.
- **Any of 1–4 fails:** display-off stays disabled, and the setting stays off.
