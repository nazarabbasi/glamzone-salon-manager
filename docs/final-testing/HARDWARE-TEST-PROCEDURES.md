# Hardware test procedures: printer, barcode scanner, fingerprint reader

**For:** the person running the final hardware tests at the PC with the devices connected (owner or Nazar).
**Status:** none of these tests has been performed in the final testing phase. Every result below is blank until you perform it. Nothing here was simulated.

## Before you start (all three devices)

1. **Use a test copy, never the salon's own data.** Run Glamzone with a throwaway data folder: either the installed test build (see `INSTALLATION-GUIDE.md`, "Test installation") or the development build with the test folder. Do not use `E:\Glamzone\DevelopmentData` and do not enrol real salon staff.
2. Sign in as the Super Admin of that test copy.
3. Keep this document open and fill in the **Result** columns as you go (Pass / Fail plus a note). Photograph anything that looks wrong (receipts especially).
4. If a step fails, **do not repeat it until it passes**: write down what happened, then continue with the next step. I will look at every failure.

---

## Part 1: Hoin SP-90A thermal printer (Windows name "POS-80-Series")

### 1.1 Setup checks (no printing yet)

| # | Step | Expected | Result |
|---|---|---|---|
| P1 | Printer connected by USB, switched on, paper loaded (80 mm thermal roll). | Green light, no red light. | |
| P2 | Windows → Settings → Bluetooth & devices → Printers: "POS-80-Series" is listed. | Listed, "Idle". | |
| P3 | Glamzone → Settings → Receipt printer: choose **POS-80-Series**, width **72 mm**, "Print the Glamzone logo on receipts" **on**, "Print item prices on receipts" **on**, "Print automatically" **on** (the default: the receipt prints when a payment is recorded). Save. | Saved, no error. | |

### 1.2 Investigate the 1–3° slant first (before judging any receipt)

**What we know.** The printer's head is one straight row of 576 dots. Glamzone sends a 72 mm-wide page with no margins, no scaling and no rotation (`src/main/ipc/index.js`, `services/receipts.js`). Software therefore cannot print a line at an angle. A slant of 1–3° means **the paper is travelling through the printer at an angle**. Usual causes, most likely first:

| # | Check | How | Result |
|---|---|---|---|
| S1 | Roll seated flat and centred | Open the cover. The roll should sit flat in the holder and not lean against one side. Re-seat it. | |
| S2 | Paper width guide (if fitted) set for 80 mm | Some SP-90A units have a movable guide or a 58/80 mm spacer. It must be at the 80 mm position, with no spacer inserted. | |
| S3 | Paper pulled out straight before closing | Pull 5–10 cm of paper straight out towards you, centred, then close the cover firmly with both hands until it clicks on both sides. | |
| S4 | Roll size within the printer's limits | 80 mm wide (±0.5 mm), outside diameter no more than the holder allows (usually 80 mm), core not crushed. A roll that is too large rubs and twists. | |
| S5 | Cover fully latched on both sides | A cover latched on one side only presses the paper unevenly. | |
| S6 | Printer standing level on a firm surface | Not tilted, nothing under one foot. | |

**Measure it.** After S1–S6, use the **long test receipt** (step P5) and a ruler:
- measure the gap between the left paper edge and the left end of the "-----" lines **at the top** and **at the bottom** of the receipt;
- if the two gaps differ by less than 1 mm over the receipt's length, the slant is gone;
- if they still differ by 2 mm or more, try a **different roll**. If the slant follows the printer and not the roll, the paper path or roller needs servicing by the supplier.

| Measurement | Top gap (mm) | Bottom gap (mm) | Receipt length (mm) | Slant gone? |
|---|---|---|---|---|
| Before S1–S6 | | | | |
| After S1–S6 | | | | |
| Different roll (if needed) | | | | |

### 1.3 Test receipts

| # | Step | Expected | Result |
|---|---|---|---|
| P4 | Settings → Receipt printer → **Print test receipt** (short). | Logo at the top, centred, about 44 mm wide, solid black (not grey or speckled). All text within the paper; nothing cut off on the right. | |
| P5 | **Print long test receipt.** | 12 services and 6 products, each with its price; Discount (10%); Paid earlier; Card (ref 4417); Online (ref JC-88231); Cash received and Change; **BALANCE DUE Rs 1,680**; "END OF TEST RECEIPT" last. One continuous receipt, cut once at the end. | |
| P6 | Measure the printed width of the "-----" line on P5. | About 72 mm, never more. The right edge is not cut off. | |
| P7 | Check P5's length (roughly 33–35 cm) and that nothing is missing between the top and END. | Complete, no gap, no second page, no blank metre of paper. | |
| P8 | After the cut, pull the receipt off. | Clean cut (full or partial cut, depending on the model), paper feeds back to the tear position, next receipt starts at the top. | |
| P9 | Logo darkness (P4/P5) | Black. If it is grey or dotted: note it. The owner can switch the logo off (Settings → Receipt printer); a darker variant can be prepared. | |

### 1.4 Real customer receipts (test copy)

| # | Step | Expected | Result |
|---|---|---|---|
| P10 | Create a test customer and a visit with 3 services (different employees) and 1 product. Collect full payment in cash. The receipt prints by itself when the payment is recorded ("Print automatically"). | Every service and the product with **its own price**; subtotal, TOTAL, PAID, Cash received, Change. Customer name and bill number correct. | |
| P11 | Another visit: apply a 10% discount, pay half by card (reference 1234). Print. | Discount line; PAID NOW; Card (ref 1234); BALANCE DUE equals the remaining amount on screen. | |
| P12 | Collect the rest later from Collect Payment (Online). Print. | "Paid earlier" shows the first payment; no balance line. | |
| P13 | Retail sale of 2 products, cash. Print. | Products with prices, no services. | |
| P14 | Settings → Receipt printer: switch "Print item prices on receipts" off, then reprint P10's receipt (Finance → Payments → open the receipt → Print receipt). | Items listed without prices; totals still shown. Switch prices back on afterwards. | |
| P15 | Switch the logo off, print the short test. | Salon name as text instead of the logo. Switch the logo back on. | |
| P16 | Printer **off** (or paper out), then print a receipt. | Glamzone reports that printing failed; the payment itself is still saved (check Collect Payment / Payments). Printer on, reprint works. | |
| P17 | Make sure **nothing prints by itself** apart from a recorded payment: open the app, sign in, browse for 2 minutes. | No paper comes out. | |
| P18 | Switch "Print automatically" off, record a small cash payment. | Nothing prints; the payment is saved; the receipt can be printed afterwards with Print receipt. Switch it back on (or leave it off if the owner prefers). | |

---

## Part 2: USB barcode scanner (keyboard mode)

**Set the scanner up first.** It must be in **USB HID keyboard** mode and send **Enter** after each code (most scanners do this by default; the manual has a "Suffix CR / Enter" setup barcode). In Glamzone: Settings → Barcode scanner → **on**.

Prepare: at least one product of each type with a barcode (**pieces**, e.g. shampoo bottle; **container**, e.g. a colour tube or bottle used in salon; **measured**, e.g. henna in grams), and one barcode that is **not** in Glamzone (any other product's barcode).

### 2.1 Reading test

| # | Step | Expected | Result |
|---|---|---|---|
| B1 | Settings → Barcode scanner → test area: scan a product. | The code appears exactly (compare with the digits printed under the barcode). | |
| B2 | Scan the same product 10 times in a row, about 1 second apart. | 10 reads, all identical, no missing or doubled characters. | |

### 2.2 Every screen

For each screen: open it, **click into a text field if the screen has one**, then scan a **known** barcode.
Expected everywhere except Receive stock, New sale and the stock-action pickers: the product pop-up opens, and **the barcode is not typed into the field**.

| # | Screen | Expected | Result |
|---|---|---|---|
| B3 | Sign-in screen (signed out), cursor in Username | Pop-up identifies the product, no stock buttons, "Sign in to continue". Username field unchanged. | |
| B4 | Dashboard | Pop-up opens. | |
| B5 | Customer Visits (and New visit) | Pop-up opens. | |
| B6 | Customers (cursor in search) | Pop-up opens; search box unchanged. | |
| B7 | Services | Pop-up opens. | |
| B8 | Inventory (cursor in search) | Pop-up opens. | |
| B9 | Inventory → **Receive stock** | The product is **added to the receipt list** (no pop-up). Scanning it again increases the quantity or shows it once. | |
| B10 | Retail Sales → **New sale** | The product is **added to the sale**. | |
| B11 | Collect Payment (cursor in an amount field) | Pop-up opens; amount field unchanged. | |
| B12 | Attendance | Pop-up opens. | |
| B13 | Finance, Expenses, Activity Log, Settings (owner) | Pop-up opens (or the Settings test area shows the code). | |
| B14 | Inventory → product → **Barcode** field (edit product) | The code is typed **into the field** (this field accepts scans as typing). | |

### 2.3 Known and unknown codes

| # | Step | Expected | Result |
|---|---|---|---|
| B15 | Scan the unknown barcode on the Dashboard. | Clear "not registered" message; nothing is created. | |
| B16 | Type a known barcode by hand in Inventory search and press Enter. | Finds the product (manual entry works). | |
| B17 | Scan while the pop-up is already open (same product). | Still one pop-up: "already open — nothing changed". | |
| B18 | Scanner **off** in Settings, then scan on the sign-in screen. | Nothing happens on the sign-in screen (the lookup is refused while switched off). Switch it back on. | |

### 2.4 Product types and stock actions (from the pop-up, signed in as Admin, then as Super Admin)

| # | Product type | Action | Expected | Result |
|---|---|---|---|---|
| B19 | Pieces | Mark as Used, quantity 1 | Stock goes down by 1 immediately; shown in Stock history with your name. | |
| B20 | Pieces | Quantity 1.5 | Refused: whole units only. | |
| B21 | Container | Only **Move to In Use** and **Mark as Empty** offered. Move 1 to In Use, then Mark 1 as Empty. | Available −1 / In use +1, then In use −1. Both in Stock history. | |
| B22 | Measured | Mark as Used, 12.5 g | Stock goes down by 12.5 g. | |
| B23 | Any | Receive stock by scanning 2 different products, quantities 5 and 3, save (Admin: no cost field). | Both stocks increase; receipt recorded; Super Admin can add the cost later. | |
| B24 | Retail product | New sale by scanning, collect payment, print receipt. | Sale recorded; stock down; receipt correct. | |

---

## Part 3: DigitalPersona 4500 fingerprint reader

### 3.1 The rule that matters most

The G2 protocol in `docs/attendance-validation-protocols.md` (Part A) was fixed **before** testing. Follow it exactly. **Do not change** the match threshold (40), the impressions setting or the minimum agreement (60) during or after the test because of the results. Those values change only by the decision rules in section A6, and **never below 40**.

> **Blocker found:** the G2 protocol runs in the **Step 0 validation tool** (`Fingerprint-Step0`, section 6 "Guided validation (G2)"). That tool and its earlier results (`results/CANONICAL-RESULTS.md`) are **not on this PC**: I searched E:, the user profile and the temp folders. Before G2 can run, tell me where the tool is (for example another drive, a USB stick or another computer), or approve rebuilding it from the protocol. Nothing can be simulated in its place.

### 3.2 Preparation

| # | Step | Result |
|---|---|---|
| F1 | HID Authentication Device Client 5.2.0.50 installed; "HID Authentication Device Service" running (Services app). | |
| F2 | 4500 plugged in; its light comes on. | |
| F3 | Two **new adult volunteers** ("Volunteer D", "Volunteer E"): not salon staff. Verbal consent noted in the session notes. | |
| F4 | Glamzone and any other program that uses the reader are **closed**. Step 0 tool window in front. Clean, dry fingers. | |

### 3.3 G2 itself (summary: the protocol document is authoritative)

1. **Enrol** each volunteer's **right index** and **right thumb**, 4 impressions each (lift the finger fully, shift slightly each time). Recommended: also enrol Nazar, Rafay and Sharjeel (right index and thumb) as extra "other people".
2. **Section 6, Guided validation:** normal scans per finger **5**, poor scans **2**, unknown fingers per person **4**, each scanned **2** times → **22 scans per volunteer, 44 in total**.
3. **One scan per prompt.** Read the yellow NEXT box aloud, press Continue, place, hold about 1 s, lift. A failed genuine scan is a result: **do not repeat it**. Use "Last scan was wrong — discard it" only for the wrong finger or person, and write down why.
4. When it says "Validation finished": **Show analysis**, then **Save results** once. Send me the saved `results/g2-validation-….json` file.

| Volunteer | Normal genuine identified (of 10) | Poor genuine identified (of 4) | Not-enrolled accepted (must be 0) | Wrong person (must be 0) | Highest other-person / not-enrolled score | Agreements (index, thumb) |
|---|---|---|---|---|---|---|
| D | | | | | | |
| E | | | | | | |

**Pass/fail (A6, at threshold 40, separately for 3 and 4 impressions):**
- **G2 passes** only with **0 false matches** and **at least 19 of 20** normal genuine scans identified.
- **Threshold** stays at 40 if the highest other-person or not-enrolled score is **below 35**. Otherwise, follow the A6 rule for 45 or 50 on the saved data.
- **4 impressions** are chosen only if they fix at least 2 genuine failures that 3 impressions had, with no extra false matches.
- **Any false match, or fewer than 19/20 → G2 fails.** The settings stay provisional and nothing goes to production.

### 3.4 Real check-in and check-out animations (in Glamzone, test copy, after G2)

Use **one volunteer**, enrolled in the **test copy** of Glamzone (Attendance → Fingerprints → record consent → enrol). Not salon staff. Settings → Attendance: fingerprint attendance **on**.

| # | Step | Expected | Result |
|---|---|---|---|
| F5 | Status shows "Ready — place your finger". | | |
| F6 | Volunteer places the enrolled finger (first scan of the day). | Rose "scanning" state appears immediately, then the **check-in** confirmation: sage tick, "Welcome", the name, the time. It appears within about 1 second and does not wait for the animation. | |
| F7 | Same finger again a minute later. | **Check-out** confirmation: plum arrow, "See you tomorrow", the time (different look from check-in). | |
| F8 | A finger that is **not** enrolled. | "Not recognised" message; nothing recorded. | |
| F9 | Overtime chip: set the overtime start (Settings → Attendance) to a time a few minutes ago, scan in and out on a test day. | Check-out shows the violet **overtime** chip with the right minutes. **Put the setting back** afterwards. | |
| F10 | Attendance → Today / Monthly: the punches appear with the right times. | | |
| F11 | Windows "Reduce animations" on (Settings → Accessibility → Visual effects → Animation effects off), repeat F6. | Confirmation appears without movement, still readable. Switch animations back on. | |
| F12 | Remove the volunteer's fingerprint at the end (Attendance → Fingerprints → Remove). | Removed; logged in the Activity Log. | |

---

## What to send back

1. This document with the Result columns filled in.
2. Photos of the receipts from P4, P5, P10–P13, laid next to a ruler.
3. The G2 results file (`results/g2-validation-….json`) and the session notes.
4. Any error message shown on screen (photo is fine).
