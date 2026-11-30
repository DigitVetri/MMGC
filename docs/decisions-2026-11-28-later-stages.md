# Decisions for Stages 4–9 (28 Nov 2026, DigitalVetri)

| Stage | Topic | Decision |
|---|---|---|
| 4 Custody | No packets | **MMGC cannot pack gold into sealed packets or put QR labels on them** (confirmed with the client). Gold is tracked as a **gold lot** per loan: at every hand-over it is **weighed and photographed** and compared with the reference weight/photos. No seals, no QR labels, no label printer. |
| 4 Custody | Hand-over confirmation | Each person on their **own phone**: giver starts; receiver picks the loan/lot on their phone (search by loan no. or customer), re-weighs, takes photos, confirms. Any weight difference beyond tolerance freezes the gold lot. |
| 4 Custody | Weight tolerance | **Admin-set tolerance in mg, starting at 0** (any difference freezes until MDs set one). A person can also freeze on a visible photo mismatch; AI photo match comes in Stage 10. |
| 5 Takeovers | KYC before paying the other lender | **Hard block**: no payout to the existing lender until KYC is verified and the takeover approved. |
| 7 Funding | Staff-time cost in profit per loan | **Admin/MD option**: per-hour cost (× real workflow step times) **or** flat staff cost per loan type. |
| 7 Funding | Expected loss | **MD-set loss table** by risk band × repayment record. |
| 8 Accounts | Accounting export format | **Open — ask MMGC's CA** (remind). Build Tally Prime XML + generic Excel export. |
| 9 HRMS | Attendance proof | **Location (geofence / field task) + selfie.** |
| 3a Approvals | 2-step for Appraiser | **Required** (28 Nov 2026): the Appraiser decides the chain's check step, so APPRAISER is in `MFA_REQUIRED_ROLES` and is MD-only to grant. |
| 7 Funding | Pledge rates | **Institution rate card + per-pledge override with a reason** (recorded now, built in Stage 7). |
| 7 Funding | Investor TDS | **Per investor, set by Accounts on the CA's advice** (recorded now, built in Stage 7). |
| 7 / 2 | Win-back opt-in | **Asked at registration and changeable on Customer 360** (the columns exist since Stage 2). |

## Decisions 30 Nov 2026 (product owner)
- Document verification by the uploader: an MD admin setting (whether the uploader may verify their own document); every self-verify is audited. No silent default — until the MD sets it, the two-person rule applies (uploader cannot verify own upload).
- Gold-loan resubmit after "sent back": staff may keep the same appraisal or choose another completed appraisal of the same customer; submit-time checks re-run on the chosen one.
- Scheme choice reason: required only when a best-fit recommendation exists and staff choose a different scheme.
- Stage 2 may be merged to main once its final review fixes are re-checked and CI is fully green.

## Open questions for MMGC

Each is a required setting or scheme field with **no default**: the feature waits until an MD chooses (policy: a money-changing rule the PDF does not state is never assumed).

| # | Question | Where it is asked in the app |
|---|---|---|
| 1 | Penal: once the grace days pass unpaid, is penal charged **from the due date** (grace days included) or **only from the end of the grace days**? | Scheme field `penalFrom` (DUE_DATE / GRACE_END) |
| 2 | What is "one month" of a loan — **calendar months from the loan date** (31 Jan → 28/29 Feb) or **blocks of 30 days**? Applies to calendar-month interest, part months, a tenure in months and dues on the loan day. | Scheme field `monthCounting` |
| 3 | For a loan dated the 29th–31st, is the monthly date in a shorter month its **last day** (as built for CALENDAR_FROM_LOAN_DATE / MONTHLY_ON_LOAN_DAY)? | Built as "last day" — please confirm |
| 4 | Is rounding applied **per day, per line of the interest breakdown, or once on the statement / payment total**? | Scheme field `roundingApplies` |
| 5 | When rounding to the nearest paisa or rupee, does an exact half go **up** or **to the even** amount? | Scheme field `roundingTieBreak` |
| 6 | When does interest fall due — **every N days**, **on the loan day each month**, or **at each calendar month end**? | Scheme field `interestDueCycle` |
| 7 | Which scheme should the appraisal **recommend** — the highest eligible amount, the lowest rate, or the highest amount that keeps LTV in the safe band? | Setting `appraisal.bestFitRule` (no recommendation until set) |
| 8 | How old may the gold rate be when a loan is booked (0 = that day's rate only)? | Setting `appraisal.maxRateAgeDays` (booking refused until set) |
| 9 | Which department does each role belong to, for escalating an overdue step to the department head? | Setting `org.roleDepartments` (escalation skips the department head until set) |
| 10 | Eligible amount = the **smallest** of (net weight × loan per gram for its purity), (metal value × maximum LTV) and the scheme's maximum amount — is this MMGC's rule? | Built as stated; please confirm |
