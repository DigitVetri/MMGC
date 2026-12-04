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

## Decisions 1 Dec 2026 (product owner)
- 1 Dec 2026 — product owner: features taken from the client's videos (F1 running #, F3 type split, F4 grouped loans table + Excel) are removed; the PDF alone governs.
- 1 Dec 2026 — product owner: F1 is removed everywhere (no running # column on any list, including the shared DataTable); lists keep their own reference columns (CID, loan no., S.No).
- 1 Dec 2026 — product owner: list behaviour "back keeps your place and highlights the opened row" (formerly F2) stays, as a normal list behaviour.
- 1 Dec 2026 — product owner: an imported loan's page shows a read-only "From the imported sheet" section (what the import stored: sheet and row, Int/EMI, closing, due now, LTV, remarks, the pending principal/interest split, ROI, months due, last paid), same permission and branch scope as the loan page.

## Decisions 1 Dec 2026 (Stage 4)
Product-owner answers to the Stage 4 (gold custody) open questions (`s4-open-questions.md`). Every other Stage 4 rule stays a required MD setting with no default.
- **Q14 — gold of imported loans:** yes. In Stage 4 a Locker person (or OH) registers an **opening lot** for each imported open gold loan (gross and net per purity, jewel counts and descriptions, at least one photo); a second person confirms it on their own phone, which creates the lot, its OPENING custody event and the loan's lot link in one transaction. A sheet weight that differs from the opening weighing is flagged to the OH (FLAG_TO_OH is the recommended choice; `custody.openingLots` stays a required MD setting).
- **Q9 — offline scope:** only the runner's own steps work without a signal (checkpoints, starting a delivery, receiving a hand-over already on the phone). Staff-to-staff hand-overs need a signal.
- **Q7 — unfreezing:** the OH proposes with an investigation note and a verification weighing; a **different person, an MD,** confirms. Staff involved in the hand-over that froze the lot are excluded. A reference correction (the original weighing was wrong) is allowed only with the MD's confirmation and a written reason.
- **Q1 — weight tolerance:** the tolerance in mg starts at 0, so any difference freezes the lot until the MDs set a tolerance (decided 28 Nov, confirmed). Hand-overs keep working while it is unset; the hand-over screens say "any difference freezes".

## Decisions 1 Dec 2026 — provisional answers (product owner; waiting for MMGC)
**Correction (2 Dec 2026): these are the product owner's provisional answers, not MMGC's.** MMGC has still to confirm them (the client question sheet of 2 Dec); the build continues on them and is changed if MMGC answers differently. Each is binding for the build until then. Where the answer was "TBC" (to be confirmed), the rule stays a required MD setting or scheme field with **no default**, and the feature waits until it is set. A provisional servicing rule (1.2–1.6) is **not** a setting: the servicing engine implements only that rule. The Settings page lists each one read-only, in plain words, under "Provisional servicing rules", marked "Set provisionally on 1 Dec 2026 — waiting for MMGC's confirmation." (never "decided by MMGC"). Where the answer is a configuration value of an existing setting (2.5, 2.7), the bootstrap (`pnpm db:seed`, `applyMmgcConfiguration`) saves it as the configured value (provisional, like the rest) — it is not a code default, and an MD can change it in Settings.

**Payments and servicing (Stage 3b)**
- 1.1 A payment goes to **interest, then penal, then principal** (the scheme's allocation order; part of the scheme editor's "MMGC standard" choices).
- 1.2 Overpayment: **the customer chooses** credit (kept on the customer, used on the next payment or another loan through an approved adjustment) or a refund (two-person payout). The counter asks every time (no setting; the payment records the choice).
- 1.3 Interest does **not** have to be cleared first; the interest (and penal) due is taken from the new amount, so a top-up pays out net of it (no setting). Part release and renewal follow 1.4 and 1.5; closing settles everything. At a part release a payment goes to interest, then penal, then principal (1.1), so the payment the release needs includes the dues ahead of principal.
- 1.4 Part release: the customer pays enough that **the remaining gold stays within the scheme's maximum LTV** at today's approved rate, using the Stage 3a eligibility of the jewels kept (no setting).
- 1.5 Renewal: **unpaid interest must be paid before renewal**; it is never capitalised (no setting). Still TBC for renewals: which schemes a renewal may use (`servicing.renewal.scheme`) and whether the old loan settles under the closing rules (`servicing.renewal.oldLoanClosingRules`) — both required, no default.
- 1.6 A renewal gets a **new loan number linked to the old one** (a new sub-head; `loans.renewed_from_loan_id`; no setting).
- 1.7 Gold-purchase deduction **types**: stone / non-gold weight, purity adjustment, melting loss, testing charges. Each **amount** is TBC: an MD sets each as a % or a fixed amount (`purchase.deductions`, required, no default).
- 1.8 EMI method: **reducing balance** (offered in the EMI scheme editor; never preselected).
- 1.9 EMI due day, late charge and bounce charge: TBC — EMI scheme fields, required, no default.
- 1.10 Foreclosure charge for EMI loans: TBC — EMI scheme field, required, no default.

**Approvals, cash and the team**
- 2.1 OH approval limit: TBC — stays required with no default.
- 2.2 The cash limit applies **per payout**, as built (final configuration with MMGC's CA).
- 2.3 Gold-loan chain: registration → KYC verification → appraisal → eligibility → approval → Accounts payout → gold custody; each step to the responsible person; escalation to the department head, then the OH. SLA hours TBC (placeholders).
- 2.4 Escalation **only alerts**; no reassignment (as built).
- 2.5 Role departments (`org.roleDepartments`, saved by the bootstrap): MD → Management; OH, Branch Manager (Operations) → Operations; Appraiser → Appraisal; Accounts Executive / Head → Accounts; Compliance; Banker / Pledge; Locker; Collection; Investment; HR / Admin; IT Administrator → IT; Marketing. The Field Runner is not in MMGC's list, so it has no department until MMGC says (2.6).
- 2.6 The 14 roles are still to be confirmed with MMGC; the current list stays.
- 2.7 Flagged customers (KYC incomplete or not verified): **Block** new loans (`customers.flaggedLoanPolicy` = BLOCK, saved by the bootstrap).

**Interest and penal (scheme fields)** — the provisional standard choices (waiting for MMGC); the scheme editor offers them as one "Use the provisional standard" button (never preselected); seeds and E2E use them.
- 3.1 Penal runs from the end of the grace days (GRACE_END). 3.2 One month = a calendar month from the loan date. 3.3 A loan dated the 29th–31st uses the last day of a shorter month (as built). 3.4 Interest falls due on the loan day each month. 3.5 Rounding once on the total (PER_STATEMENT). 3.6 An exact half rounds to even. 3.7 "Both days charged" with a part-month threshold above 1 day: 15 Jan → 15 Feb = 32 days, the scheme's normal rule (as built). 3.8 Minimum days on closing = interest for the minimum period − interest already charged (as built).
- 3.9 After the tenure ends, overdue interest is charged at **a higher rate**; the rate is TBC — a required scheme field with no default (to be added with the servicing engine; until then no scheme can say it).

**Appraisal and booking (4.x):** no answers — every rule stays as built.

**Imported loans**
- 5.1 The sheet's pending interest **includes the import day**, so new interest starts **the next day** (a Stage 3a change, made by the servicing engine).
- 5.2 No minimum-days charge on imported loans; 5.3 no penal on interest pending at import; 5.4 until an MD assigns a scheme the loan shows the sheet balance as of the import (all as built).

**Documents and advice**
- 6.1 The agreement wording comes in English from MMGC's legal adviser (pending).
- 6.2 A loan agreement must contain the **customer name, loan number, amount and jewel list** placeholders, as well as `{{schemeTerms}}`. A template without them is refused when saved, and booking refuses a FINAL version published before this rule.
- 6.3 System-written lines stay English only. 6.4 The accounting export is both Tally Prime and Excel (Stage 8). 6.5 AI reading of printed Aadhaar is approved.

## Decisions 30 Nov 2026 (Stage 3a review)
Product-owner answers to the Stage 3a final review's questions.
- **Q1 — closing an approved request before payout:** an OH or MD who is not the raiser may close an approved gold-loan request before its payout, with a reason. It is audited and the request's appraisal is freed.
- **Q2 — a rejected request's appraisal:** it is freed and may be reused for a new request while its gold rate is within `appraisal.maxRateAgeDays`.
- **Q3 — "both days charged" with a 1-day part-month rule:** closing on the monthly date counts as one month with no extra part month (15 Jan → 15 Feb = one month). This holds at every monthly boundary (15 Jan → 15 Mar = two months). It applies only to a part-month threshold of 1 day; larger thresholds keep the scheme's normal part-month rule until MMGC answers the open question below.
- **Q4 — agreement version for new loans:** a loan pins the latest FINAL agreement in the customer's language, else the latest FINAL in English. When there is no FINAL version, booking is refused ("The MD must publish a final loan agreement first."). A loan is never booked with a draft.
- **Q5 — UPI payouts:** a UPI payout may only go to the customer's own UPI id. UPI ids are saved on the customer record like bank accounts (in the KYC vault, masked in lists, changes audited with a customer event, the same duplicate rules). A UPI payout picks a saved id, and the payout check (the service) verifies again that it is still the customer's current id; the database checks it when the payout is written.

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

## Open questions for MMGC (Stage 3a)

Collected from the six Stage 3a tracks and the integration. Where a question changes money, the app has a required
setting or scheme field with **no default** (the feature waits for an MD), or it is built as stated below and marked
"please confirm".

**Interest (scheme rules, track A)**
- Calendar months then daily: are leftover days divided by the length of the loan month they fall in (built), or by the calendar month's own days?
- A loan dated the 29th–31st: is the monthly date in a shorter month its last day (31 Jan → 28 Feb; 29 Feb 2028 → 28 Feb 2029)? Built so.
- "Count a part month as full" under ÷ 30 or × 12 ÷ 365: an unfinished month costs one month, a finished 28-day month 28/30 — accepted, or extend to month end / use calendar months?
- First stub cycle "fold into the next month" applies only when the loan is not dated the 1st — confirm.
- "Both days charged" also charges penal for the as-of day; a due item is overdue when (as-of − due date) > grace days — confirm.
- Penal on principal runs from the first overdue due date; penal on overdue interest per unpaid instalment; after the tenure, overdue interest = interest charged before the tenure end — confirm.
- Minimum days on closing = interest for the minimum period (same rounding) − interest charged — confirm.
- A part month counted as full applies to any as-of amount (statement, payment), not only to closure — confirm (or choose "closing only" in the scheme).
- PER_STATEMENT rounding on a tiny loan rounded below its interest takes the rest off penal (never negative) — confirm.
- The scheme editor makes the MD choose the part-month option explicitly (no preselection) — keep?

**Imported loans (track A, F, integration)**
- No minimum-days charge on an imported loan (its real start is unknown) — confirm.
- Interest already pending at import draws no penal (its due dates are unknown) — confirm.
- Under "both days charged" with a part-month threshold **larger than 1 day** (e.g. 7 days): does closing on the monthly date also count as exactly one month? Example: ₹1,00,000 at 3% a month, ÷ 30, closed 15 Jan → 15 Feb: **₹3,200** (32 days — built, the scheme's normal rule) or **₹3,100** (one month of 31 days, as for the 1-day rule)?
- Under "both days charged": is the import (as-of) date already included in the sheet's pending interest? If it is, charging after the import starts the next day; if not, it starts on the import date (built). This will be a required choice on the assign-scheme screen.
- Each imported loan needs its scheme and opening anchor (import date or original loan date) assigned by an MD before interest after the import date is worked out; until then it shows the sheet's balance "as of the import" — confirm this is acceptable for the first months.

**Appraisal and eligibility (track B)**
- Eligible amount is rounded down to the paisa; the metal value is rounded half up — confirm.
- Valuing a jewel above its tested purity is allowed with a reason and highlighted at the check step — or should it be OH-only, or refused?
- What exactly does "highest amount within the safe band" mean for the recommendation (built: the highest eligible amount among schemes whose LTV at their maximum amount stays below the safe band)?
- LTV bands are still the Stage 1 demo values (safe below 90%); the PDF lists 85 / 90 / 95% — confirm the bands (Stage 6 switches to the PDF's).

**Approvals and escalation (track C, integration)**
- The OH approval limit (`approval.limits`) has no default any more (the ₹2,00,000 of Stage 1 was an assumption): what is MMGC's limit?
- Escalation only notifies (it does not move the step to someone else); level 3 goes to the OH even for steps the MD owns — confirm.
- The approval chain, step deadlines (SLA hours) and escalation hours are placeholders until MMGC confirms them.

**Payouts, booking and ledger (track D, integration)**
- Cash limit: do several cash payouts to one person on one day add up against the limit (per person per day), or is it per payout (built)? — ask MMGC's CA.
- A scheme switched off after the request was approved still books — should booking refuse it? Should booking also refuse a scheme version superseded after approval (submit and resubmit already refuse it)?
- A loan's disbursal posting cannot be reversed from the ledger screen (a loan correction is Stage 3b servicing) — accepted.
- Loan documents that keep failing are retried automatically; Accounts get a My-actions item after 3 failed attempts (an operational number — change if MMGC prefers).

**Loan documents and wording (track E)**
- The receipt's acknowledgement sentence and the signature captions on the agreement, slip and receipt were written by the developers; every page prints "DRAFT wording" until MMGC confirms or replaces them.
- (Answered 30 Nov, Q4: no loan is booked with a DRAFT agreement any more. Loans booked earlier keep the version they pinned.)
- Must the lawyer's agreement contain more required placeholders than `{{schemeTerms}}` (e.g. customer name, loan number, principal, jewel table)?
- System-generated sentences (scheme terms, slip and receipt labels, amount in words) are English; Tamil comes only from MD-written Tamil templates. Does MMGC want Tamil translations of the generated sentences (supplied by MMGC)?

**Gold-loan journey (track F, integration)**
- A scheme-choice reason is required only when a recommendation exists and another scheme is chosen (product owner, 30 Nov) — recorded.
- When no GOLD_LOAN document checklist is set up, a request can still be submitted (none required). Should a gold loan be refused until MMGC sets up its checklist (Settings → Document checklists)?
- Flagged customers (Aadhaar not verified, imported and not yet checked): the MD chooses Block or Warn in Settings; until then such loans are refused.

## Open questions for MMGC (Stage 4)
Every Stage 4 rule the PDF does not state is a required MD setting with no default: until an MD saves it, the feature waits or refuses with a plain message and the MDs see one "set it in Settings" item per setting. Answers below are recommendations, not decisions; the 1 Dec product-owner answers above are provisional until MMGC confirms.

**Weighing and hand-overs**
- Weight tolerance in mg (`custody.weightToleranceMg`): unset reads 0 mg, so any difference freezes; recommended: the readability of the scales at every desk, one scale model everywhere.
- Compare the gross weight at hand-overs, net = gross − the lot's fixed stone weight (built that way; confirm) (`custody.weightToleranceMg`).
- When an unreceived hand-over reminds the receiver and tells the OH (`custody.handoverAlert`); recommended 10 and 30 minutes.
- How long booked gold may stay at the counter (`custody.counterToLocker`); recommended "in a locker before closing time"; gold arriving after that time is overdue at once (built; alternative: due the next day).
- Who holds a newly booked lot until the locker (holder of record at booking; built: the appraiser of record).
- One whole-lot photo per hand-over is required, more optional; any Locker person of the branch may give from its locker; gold changes branch only through a runner (built that way; confirm).

**Freeze and unfreeze**
- Unfreeze rules (`custody.unfreeze`): exclude the people involved in the freezing hand-over; allow a reference correction only with the MD's confirmation and a reason.
- A staff flag on an already-frozen lot is recorded on the audit trail with OH / MD alerts (not in a custody table) (no setting; confirm).

**Runner and offline**
- Gold in transit alerts (`custody.transitAlert`); recommended the OH after 60 minutes, the MDs after 120.
- A runner phone with no location (`custody.runnerLocation`); recommended REFUSE when permission is off, allow with a reason and an OH alert when there is no fix.
- An offline step that no longer matches the server freezes the lot (`custody.syncConflict`; unset = freeze); recommended yes.
- Confirm that locker rooms have Wi-Fi or mobile signal (staff-to-staff hand-overs need a signal).

**Surprise audits**
- Frequency, sample, start window, hours to complete (`custody.audit`); recommended weekly, 5 % with at least 5 lots per locker, working hours, the same day.
- Second person on an audit (`custody.audit.secondPersonRoles`); recommended OH or Compliance.
- An audit may still be started after its due time, with the OH's overdue item (built; confirm) (`custody.audit`).
- A branch with no gold in a locker gets no audit record for the period (built; confirm) (`custody.audit`).

**Gold of imported loans (opening lots)**
- A sheet weight that differs from the opening weighing (`custody.openingLots`); recommended FLAG_TO_OH. The import does not yet map the GOLD MASTERSHEET weight columns.
- Where an imported loan's gold is kept at confirmation (built: the confirmer chooses the locker).

**Insurance and gold position**
- Valuation basis, expiry warning days, early warning % (`insurance.check`); recommended the latest approved rate, 30 days, 90 %.
- A lot whose reference was corrected after a freeze is shown unvalued until re-appraised (built), or valued pro rata by purity (`insurance.check`).
- Policies naming exactly the same lockers add up; different sets that share a locker are compared each on its own (built; confirm with the insurer) (`insurance.check`).
- The optional early warning: a flag on the screen only (built), or also an MD item (`insurance.check.earlyWarningPercentOfCover`).

**Access**
- Role list for custody permissions (give, receive, flag, verify, unfreeze, lockers, audits, insurance, position) as proposed in Q16.
- Two-step sign-in for Locker staff (not built until answered).
- Duplicate jewels by description and weight wait for the Stage 10 photo match; identical photos are already flagged.

## Decisions 3 Dec 2026 (product owner) — applied in Stage 3b integration

- **One MD changes money settings alone, live at once** (no second-MD confirmation): an MD's gold rate is approved at once; an MD assigns an imported loan's scheme and it applies at once. Every MD is told in My actions. Accounts / OH gold-rate proposals still need an MD who is not the proposer. Correction requests (OPENING_CORRECTION) keep their approval (they change one loan's figures, not a setting).
- **No cheques** as a payment mode anywhere (cash, UPI, bank transfer). A cancelled cheque stays only as a KYC proof of the bank account.
- **One company** (AP, GRC, MAX are brands); **Excel only** (no Google Sheets); **renewal = a new loan number linked to the old one**.

## Open questions for MMGC (Stage 3b)

Each is a required setting or scheme field with no default (the feature refuses with a plain message until an MD sets it), or a rule built on the recommended option and listed here to confirm.

**Payments**
- UTR checks: post a UPI / bank payment at once, or hold it until Accounts confirm the bank statement? (built: post at once) — A-3.
- Cash receipts block: per receipt, or all cash from one person in a day? (built: per receipt) — `cash.limits`.
- Refund modes for customer credit: own bank / UPI only, or also cash? — CREDIT_REFUND payout.
- Receipt and WhatsApp receipt wording, English and Tamil (receipts print "DRAFT wording" until an MD publishes a FINAL template) — template `PAYMENT_RECEIPT`.
- MMGC's UPI id for the receipt QR — `payments.upiVpa`.
- Interest income at month end as well as at payments (**CA**) — `ledger.interestRecognition`.
- Who raises a counter refund the customer asked for (Accounts / OH today) — S-10.
- Opening-balance correction: who raises / approves (placeholder: Accounts or MD raises, another MD approves) and how its interest is charged — chain `OPENING_CORRECTION`, `servicing.openingCorrection`.

**Top-up and renewal**
- Top-up: keep the maturity or restart the tenure; minimum days on the topped-up amount — `servicing.topUp`.
- Top-up takes the penal due from the payout as well as the interest (built) — S-2.
- Renewal: which schemes; old loan under the closing rules; renewal day charged on one loan or both — `servicing.renewal.scheme`, `servicing.renewal.oldLoanClosingRules`, `servicing.renewal.renewalDayInterest`.
- Approval limit for top-ups / renewals (built: the gold-loan OH limit) — `approval.limits`.

**Part release and closing**
- Part release approval (placeholder: one OH step) and the payment rule (built: the kept jewels must cover what is still owed; LTV on principal only — or principal + interest?) — chain `LOAN_PART_RELEASE`.
- Closing: the rounding difference a closing may clear to the rounding account (₹0 = none) — `closing.roundingTolerancePaise`.
- Closing quote valid for its day only; hand-back witness = another staff member of the branch on their own phone (built) — C-4, C-5.

**Gold purchase**
- Deductions (each % or fixed), and whether stone / purity deductions apply when the appraisal already measured them — `purchase.deductions`, S-8.
- A loan larger than the gold's net value: refuse, or the customer pays the difference — `purchase.shortfall`.
- Deductions in the books: lower price or fee income (**CA**) — `purchase.deductionAccounting`.
- Buying rate: the loans' approved rate, or a separate buying rate — `purchase.rateBasis`.
- One MD or two MDs approve a purchase (placeholder: one MD who did not raise it) — chain `GOLD_PURCHASE`.
- Consent-form wording, English and Tamil — template `PURCHASE_CONSENT`.

**EMI loans**
- Percentage late charge: how a part month is counted (refused until set) — scheme field `lateCharge`.
- Foreclosure "interest to the foreclosure date" between EMI dates: by days on the outstanding principal or the whole month (refused between EMI dates until set) — scheme field `foreclosure`.
- Bike / car limit as a % of the vehicle's value, or the scheme maximum only — scheme `maxAmountPaise`.
- Processing / documentation fee, insurance, GST on EMI loans (**CA**) — not built.
- Hypothecation on the RC before payout or tracked after (built: after) — vehicle record.

**Auto-approval policies**
- Which policies and numbers to start with (none exist until an MD saves one) — `/admin/policies`.
- "No overdue" over N months for a loan younger than N months (built: not proven clean, people decide); only this loan or every loan of the customer (built: this loan); "KYC verified" also refuses an expired document? — F-6, F-7, F-8.
- Daily report time and recipients (placeholder 08:00, OH and every MD) — `policies.dailyReportTime`.

**Engine rules to confirm (CA)**
- A due paid in full on its date counts as paid when the dues fall at the calendar month end (two rare configurations) — S-1 / S-2 of the engine report.
- Penal after the tenure end on overdue interest uses an approximate queue position (rare) — engine deviation 7.
- A higher rate after the tenure (3.9) needs a scheme field — S-7.

## Open questions for MMGC (Stage 7)

Each is an MD setting with no default (Settings → Funding / Investors / Treasury / Profit). Until it is set, the screen that needs it refuses with a plain message.

- `pledging.enabled`, `pledging.consentRule`, `pledging.capVsCustomerDues`: does MMGC pledge customers' gold onward, with what customer consent, and how much against what the customer owes.
- `ipm.approvals`, `pledging.approvalLimits`: who approves IPM members and pledges, and up to what amount.
- `pledging.carriers`, `pledging.moneyRoute`, `pledging.accounting`, `pledging.closingReturn`: who carries gold to the bank, where the loan money lands, how pledges are booked, and how gold comes back when a customer closes.
- `investors.eligibility`, `investments.terms`, `investments.rates`: who may invest, the interest method and tenures, and the rate card.
- `investments.approvalLimits`, `investments.payoutApproval`, `investments.signer`: who approves an investment and a payout run, and who signs the receipt.
- `investments.withdrawal`, `investments.maturity`, `investments.onDeath`, `investments.loanAgainst`: early withdrawal, what happens at maturity, on an investor's death, and loans against an investment.
- `investments.openingInterestFrom`: for investments running at go-live, interest is counted from the last paid date or from the start.
- `funding.cashAllowed`: is investor money accepted or paid in cash.
- `tds.investor`: the CA's TDS rule for investor interest (section, rate, threshold, no-PAN handling).
- `funding.reserves`: money always kept aside (bank and each branch's cash). The funding check at approval starts only once this is set. To decide: should approvals instead be blocked until it is set?
- `funding.checkScope`: which approvals besides takeovers the funding check covers, and from which amount.
- `funding.ownCapital`: the MDs' own money in the business and its yearly cost (used for the average cost of money).
- `profit.staffCost`: staff cost per loan, by loan type (only a flat amount per loan is built; per hour × time spent is not).
- `profit.expectedLossTable`: expected loss per LTV risk band (DigitalVetri's suggested values can be filled in, then saved by an MD).
