# Reference: MMGC's current app — "Collections Desk"

Source: public `app.js` (953 lines, vanilla JS SPA, no build step) of
`collection.147.93.105.212.sslip.io`, analysed 2026-11-27. Server logic (interest,
queues, LTV band calc, outcome list) is server-side and not visible.

This is the **demo app DigitalVetri built and gave MMGC**; MMGC staff use it today.
Client feedback on it: `client-feedback-2026-11-27.md`.

**MMGC-360 must match or beat every feature below.**

## Shell & roles
- Roles: `manager`, `collector` only. Login = pick name (dropdown, names public pre-login) + 4–6 digit PIN. Starter PIN 1234, forced change.
- Collector nav: Today, All loans, My day. Manager adds: Activity log, Dashboard, Payment check, Admin.
- Mobile: tables→cards, bottom tab bar, Call/WhatsApp buttons.

## Screens
### Today's follow-ups (`#/`)
- Order: MASTER S.No / most overdue / biggest due / highest LTV. Manager staff filter (Everyone, Unassigned, each staff).
- Buckets: **Broken promises** (promised, didn't pay) · **Promised today** · **Follow-up due** (call-back scheduled ≤ today) · **Overdue** (dues pending, never contacted) · **Upcoming** (next 7 days) · **Done today**.
- Type filter: All/Gold/Unsecured/Bike/Car. Grouped per customer.
- Columns: S.No, Customer+CID, Types+loan count, Due now, Overdue (months/days; red ≥180d, amber ≥60d) + LTV badge, Last paid, Last follow-up (outcome, promise, staff, age, ⏰ next, note), Follow by · Support, Phone, Actions (Call, WhatsApp, Log).

### Customer page (`#/c/:cid`)
- Hero: name, CID, S.No, full/Aadhaar name, follow/support staff, next follow-up, worst LTV; totals (principal, pending principal, due now, closing, open loans).
- Actions: call each phone, WhatsApp, Log follow-up, Record payment.
- Loan cards: status (Not yet due / Due / Up to date / Needs review / Closed), all loan fields, **document location tracker** (per doc: With customer / With us, who+when).
- History timeline: follow-ups, payments (voided struck through), field-edit audit (old → new).

### Log dialog (core workflow)
- Scope: all loans or one loan. Channel: Call / WhatsApp / Visit / Walk-in.
- Outcomes (server list): NO_ANSWER, SWITCHED_OFF (save instantly), PROMISE, PAID, CALL_BACK, VISIT, + dispute / wrong number. Each outcome has default "next follow-up in N days".
- PROMISE: date chips (Today, Tomorrow, +2, +3, +1 week, +15 days, picker), time chips (10AM/12PM/3PM/6PM), amount.
- PAID: loan, amount (capped at closing), date (≤ today), mode Cash/UPI/Bank/Cheque/**Adjustment** (moved between loans: from/to loan no; not counted as cash), split interest/principal (auto interest-first).
- Remarks with **voice typing (English en-IN / Tamil ta-IN)**.
- After tapping Call/WhatsApp, returning to the tab within 30 min auto-opens the Log dialog.

### All loans (`#/loans`)
- Filters: sort (S.No, due, overdue, closing, newest, CID, LTV), type, status (Open/Needs review/Closed/All), staff, months due (1+/3+/6+/12+), pending principal ranges (₹0, ≤50k, 50k–1L, 1–5L, 5–10L, 10–25L, >25L, custom), LTV band.
- KPIs: Loans, Pending principal, Pending interest, Closing, Due now.
- Columns (MASTER-sheet order): S.No, CID, Nick name, Type, Sub head (loan no + vehicle no), Principal, Int/EMI, ROI, Loan date, Bill date, Pending principal, Pending int, Months, Closing, Due now, DIFF/LTV, Last paid date/amt, Contact, Follow by, Support by. Per-customer subtotal rows. Excel export.

### Activity / My day (`#/day`)
- Date + staff filter. KPIs: follow-ups logged, collected, promises taken, no answer. Table of every log. Excel exports.

### Dashboard (`#/dash`)
- Alerts (payment check, unassigned loans, review loans, data issues).
- Collections: today / week / month, follow-ups today, promises kept % (30 d), queue size.
- Portfolio: open loans, pending principal, pending interest, closing; table by type.
- Gold LTV risk bands (Safe <90 / Watch 90–100 / High 100–120 / Critical 120+ — thresholds are settings).
- Gold interest overdue aging. Staff performance table. Biggest dues, latest payments, disputes & wrong numbers.

### Payment check (`#/check`) — exists only because the Google Sheet is master
Waiting for sheet / Amount mismatch / Only in sheet / Loan not in sheet / Matched / Balance drops.
**Not needed in MMGC-360** (single source of truth), but bank-statement reconciliation replaces it.

### Admin
- Google Sheet link (5-min read, optional write-back), Excel import with import report + data-issue list (subtotal mismatch, future date, duplicate loan no, Aadhaar length, phone, row without CID, bad date), staff name aliases (DEEPAK→DHEEPAK), staff & PINs, settings (company name, LTV thresholds, WhatsApp template with `{name} {staff} {company} {type} {loan} {due} {months}`), daily backups (30 days), exports.

## Data model (inferred)
- **Customer:** cid (`CID0003`), sno, nickname, full_name, aadhaar_name, aadhaar, phones[], notes.
- **Loan:** loan_no ("sub head", prefixes like GRC/MAX/AGF/US/1US/BIKE), type GOLD/UNSECURE/BIKE/CAR, status OPEN/REVIEW/CLOSED, principal, int_emi, roi (monthly %), loan_date, bill_date, pending_principal, pending_int, months_due, closing, due_now, last_paid_date/amt, return_date/amount, ltv (sheet "DIFF"), vehicle_no/name/status, parking, reference, follow_by, support_by, docs{}.
- **Follow-up:** channel, outcome, scope, promise date/time/amount, next date/time, note, staff.
- **Payment:** amount, mode, paid_on, interest_part, principal_part, adj_from/to, source, voided + reason.
- **Audit:** entity, field, old → new, staff, time.

## Observed interest pattern
ROI is **per month**: ₹2,81,000 × 3% = ₹8,430/month; 7 months due → pending ₹59,010.

## Weaknesses MMGC-360 fixes
- Two sources of truth (sheet + app) → reconciliation headaches.
- Weak auth (public staff list, 4-digit PIN, starter 1234), only 2 roles, no per-staff data scoping.
- Payment void without approval, unlimited back-dating, no receipts.
- Single local machine, local backups only.
- No gold items/weights/purity, custody, appraisal, takeovers, pledges, accounts, HR, branches.
