# Glamzone Salon Manager: user guide

**For:** the salon owner (**Super Admin**); also the full reference for front-desk staff (**Admin**), whose short guide is `FRONT-DESK-GUIDE.md`.

Glamzone runs on the salon PC and works offline. Everything is saved immediately; there is no "Save all" to remember.

## 1. Who can do what

| | Super Admin (owner) | Admin (front desk) |
|---|---|---|
| Customers, visits, services, retail sales, collect payment, stock use, receive stock, attendance today | ✅ | ✅ |
| See amounts: bill totals on the Dashboard, revenue, costs, profit | ✅ | ❌ Admin sees only the amount due when collecting a payment, the service price list, and **their own** collections today (Dashboard → My day) |
| Discounts | Any amount (with a notice above the employee limit) | Up to the **employee discount limit** you set in Settings (15% unless you change it), or a lower limit you set for that employee, or none |
| Finance & Reports, **Visualise**, Expenses, Staff & Accounts, Activity Log, Backup & Restore, Settings | ✅ | ❌ "This page is for the salon owner" |
| Employees' CNICs | ✅ after entering the password; every view is logged | ❌ never |
| Customers' phone numbers | ✅ in full | Only the last two digits (`••••••••67`), so two customers with the same name can be told apart. Search customers by name **or phone number**: the match is shown with the number masked. To change a number, type the new one in the customer's form; leaving it empty keeps the stored number |
| Service prices | ✅ Services → **Price list** (and Manage services to change them) | ✅ Services → **Price list** (read only) |

The owner's account is the only Super Admin. Glamzone signs you out after a period without activity (owner's choice: 10, 15, 30 or 60 minutes).

## 2. Signing in

- Type your username and password. After 5 wrong passwords the account locks for 15 minutes.
- **Front desk, forgot your password?** Ask the owner to reset it. You get a temporary password and must choose a new one at the next sign-in.
- **Owner, forgot your password?** Choose **Forgot password? Reset by email**, or **Use recovery key** (see `BACKUP-AND-RECOVERY-GUIDE.md`).

## 3. Everyday work

### A customer arrives
1. **Customer Visits → New visit.** Find the customer (name or phone), or create a **New customer**.
2. Add each service and choose **who did it**. Each service keeps its own employee.
3. Add any products sold during the visit.
4. Save. The bill is created.

### Collecting payment
1. **Collect Payment** (or **Collect payment** from the Dashboard's outstanding list).
2. Choose the customer; their unpaid bills are selected.
3. Optional **Discount…**: percentage, with a reason.
4. Enter the payment: cash (with the amount received, so Glamzone shows the change), card (last digits or reference) or online (transaction reference). Several methods can be combined, and part payment is allowed.
5. Record it. The receipt prints by itself (when "Print automatically" is on). A partly paid bill stays on the outstanding list as **Partially paid**.

### A customer asks how much a service costs
**Services → Price list.** Type part of the service name (or pick a category). The price shown is exactly what the bill will charge.

### Selling products only
**Retail Sales → New sale**: scan or search the products, then collect payment.

### Stock
- **Scan a product** anywhere: the product pop-up opens with its stock and the allowed actions.
  - **Pieces** (bottles, packs): **Mark as Used**, whole numbers only.
  - **Containers** used in the salon: **Move to In Use**, later **Mark as Empty**.
  - **Measured** products (grams, ml): decimals allowed, for example 12.5 g.
- **Inventory → Receive stock**: scan or pick each delivered product and enter the quantity. The owner can enter costs (front desk cannot); costs can be added later.
- Products low or out of stock show a badge on Inventory.

### Attendance (when fingerprint attendance is on)
Employees place their finger on the reader: the first scan of the day is a check-in ("Welcome"), the next is a check-out ("See you tomorrow", with an overtime note after the overtime start). Nobody needs to be signed in. **Attendance** shows today's list; the owner can correct a day (with a reason, logged).

## 4. For the owner

| Page | What it is for |
|---|---|
| **Dashboard** | Today at a glance: visits, outstanding customers (with amounts for the owner only), low stock. **My day**: what *you* collected today (total, cash, card, online) and the visits *you* recorded. Each employee sees only their own; updates by itself after every payment |
| **Finance & Reports** | Revenue (after discounts, by bill date), money received (by payment date), outstanding, expenses, cost of products, profit, by service, employee and product; CSV export |
| **Visualise** | Charts of revenue, customers, services, inventory and employees. Choose the period, a comparison period, grouping and filters (employee, service, product, category, customer, payment method). Click any bar or slice to see the records behind it. **Customize** lets you hide, resize and reorder the charts (**Reset layout** restores them). It updates by itself when data changes. Figures use the same rules as Finance & Reports. |
| **Expenses** | Rent, salaries, utilities…, with categories |
| **Staff & Accounts** | Employees (CNIC, job role, services they perform, discount limit) and front-desk logins |
| **Activity Log** | Every important action, in plain English, with who and when. It cannot be edited; **Verify activity log** confirms nothing was changed or removed. |
| **Backup & Restore** | See `BACKUP-AND-RECOVERY-GUIDE.md` |
| **Settings** | General (sign-out time), **Employee discounts** (the most any employee may discount a bill: slider 0–100%, default 15%, **Save changes**), Account recovery (email, Gmail sending account, recovery key), Attendance & reception, Receipt printer, Inventory & barcode scanner |

**Customer history:** open a customer to see every visit, service, employee, product and payment. Amounts are shown to the owner only.

## 5. Receipts

- Printed on the thermal printer, 72 mm wide, with the Glamzone logo, each service and product with its price, the discount, the payments and any balance due.
- Reprint: Finance → Payments → open the receipt → **Print receipt**.
- The owner can switch the logo, item prices and automatic printing on or off in Settings → Receipt printer.

## 6. Good habits

1. Close Glamzone properly at the end of the day (it makes a backup).
2. Plug in the USB backup drive once a week (see the backup guide).
3. Never share passwords; each front-desk person should have their own login.
4. Keep the recovery key (paper and PDF) locked away, separately from the PC.
5. If something looks wrong, check the **Activity Log** first: it shows who did what and when.
