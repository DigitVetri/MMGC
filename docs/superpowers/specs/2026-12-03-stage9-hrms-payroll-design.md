# Stage 9 — HRMS & payroll — Design

- **Date:** 3 Dec 2026 (overnight) · **Status:** draft 3 Dec 2026 (overnight) — for PO review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (§5 stage 9: "Employees, attendance (app + location), leave, shifts, salary structures, PF/ESI/PT/TDS, incentives from real work, advances, expense claims, payslips, performance, letters, exit (instant access removal)"; gate "A test payroll equals the last actual payroll")
- **Execution plan:** `.superpowers/sdd/stage9/s9-plan.md`
- **Depends on:** Stages 1–4 and 3b only (see §0.1 "Earliest start"). Reads Stages 5, 6 and 7 later through registries; shares three small pieces with Stages 6 and 7 (§0.1).

## 0. Sources and precedence

1. **The proposal PDF** (`.superpowers/sdd/proposal.txt`) — §14 (every row of the table, the "Payroll · 3 sources, 1 monthly run" diagram and "Why it matters"), §2.3 ("People — attendance, payroll and incentives handled separately — extra work and disputes over incentives"), §16.1 (HR and Admin: "attendance sheets, payroll calculation, incentive disputes" move to the system; "hiring and people matters" stay with people), §16.2 ("Monthly payroll and incentives — 1–2 days → a review and an approval"), §17 ("Staff exit — access is removed the moment a staff member is marked as leaving"; "Who can see what — … account numbers are masked by default, and every reveal is recorded"), §20.1 ("HR policies: salary structures, leave rules, incentive rules"). It wins over everything except product-owner decisions.
2. **Product-owner decisions:** decision 28 Nov (attendance proof = **location (geofence / field task) + selfie**); 2–3 Dec (one MMGC company — **no employer split** in Stage 9; no cheques; one MD changes settings alone, live at once; one MD is the Owner of permissions; the MD creates every staff login in the app — general item 8; Excel only; AI only suggests, a person confirms); `docs/client-questions/source/v7/po-answers.json` v6 stage9: item 2 (salary parts per person incl. DA, HR updates), item 3 (pay format gross / CTC / take-home and the 50 % wage rule), item 5 (incentive rules per role set by the MD in the app), item 6 (perquisite tax on staff benefits + Form 16 source), item 7 (the software makes the return files, the CA uploads them, Accounts pays with a second-person check), item 1 (removed: one company).
3. **Settings build list** (`docs/client-questions/source/v4/settings-list.json`, stage9 items 9#3 … 9#43 and general#26): each item is a **REQUIRED** MD setting with **no default**; every listed option is built. 9#2 (cost split between employing companies) is **dropped** (PO: one company, no employer split); only its "show cost per department" part is kept, as a report (§11). "Bank account per employer" in 9#31 becomes one paying bank account.
4. **DigitalVetri internal defaults** (`docs/client-questions/source/v3/defaults/stage9.json`, cited "DV 9.xxx"): seeded with `def(...)`, editable, labelled "DigitalVetri default — change in Settings". A DV value that changes pay, deductions, tax or money out is **not** seeded: it becomes REQUIRED with the DV value shown only as the suggested option.
5. **Client questions MMGC answers in the morning** (`v7/short/stage9.json`): S9-Q1 gratuity, S9-Q2 HR policy, letterhead and letter signer, S9-Q3 last 3 months' payroll, attendance and challans (the gate fixture), S9-Q4 opening balances per person.
6. Anything in none of these: an MMGC pay / HR rule is a **REQUIRED** setting (listed in §15); an engineering choice takes the safest, simplest option (§15).

Statutory values (PF, ESI, EDLI and admin rates, professional-tax slabs, Labour Welfare Fund, income-tax slabs, minimum wages) are law, not MMGC choices, but they change by notification and a wrong value moves money: they are **REQUIRED** settings the CA confirms. Settings offers a "Fill with this year's statutory values" button that pre-fills the form from a table DigitalVetri keeps in the code (with its notification reference); nothing is saved until HR or an MD reviews it and saves with the CA's note.

### 0.1 Earliest start (what Stage 9 needs, and from whom)

Stage 9 is planned to start **as early as possible**: right after Stage 5 contracts lands on main, in parallel with Stage 5 and Stage 6 tracks (at most three heavy tracks at once on the laptop).

**Hard needs — Stages 1–4 and 3b, already on main:**

| From | What Stage 9 uses |
|---|---|
| Stage 1 | `staff`, `staff_roles` (14 roles incl. HR_ADMIN), `branches`, `department` enum, `is_department_head`; permissions matrix and `MFA_REQUIRED_ROLES`; settings registry (`required` / `def`, `getRequiredSetting`); audit log (`recordAudit`, reveal logging); sessions and `setStaffActive` / `setStaffRoles` (both revoke sessions — the exit "same moment" removal); action items; worker job registry; `gatedAction` I6 idempotency; i18n; `@mmgc/ui` (DataTable, side panel, `ConfirmButton`), `useListPanel`, Excel export |
| Stage 2 | vault crypto helpers (`encryptSecret`, `vaultAad`, `lookupHash`, masked display, recorded reveal); S3 storage and `vaultPhotoResponse`; the AI provider (`getAiProvider`, `FakeAiProvider`, `logAiCall`) for reading expense bills; the document-expiry job pattern |
| Stage 3a | workflow (`raiseRequest`, `decideStep`, chains, SLA timers, escalation, `org.roleDepartments`); payouts with two people (`preparePayout` / `checkPayout`); ledger (`post`, `reverse`, `accountCode`); document templates with MD approval, PDF generation and the outbox; loan request / loan fields for incentive credit (raiser, follow-by, support staff); `cash.limits` and `assertCashAllowed` (cash salary) |
| Stage 3b | payments (collection credit), top-ups, renewals, gold purchases, EMI loans, auto-approval policies (auto-approved top-ups — 9#16), `document_jobs` outbox |
| Stage 4 | custody: lots and open hand-overs held by a staff member (exit block, DV 9.318), surprise audit service (DV 9.328), the field PWA offline queue and location capture pattern (offline check-in, DV 9.066), the photo upload route pattern (selfies) |

**Shared with Stages 6 and 7 — whichever contracts task lands first creates it exactly as the other stage's spec describes; the other only adds values (`ALTER TYPE … ADD VALUE IF NOT EXISTS`):**
- Workflow subject widening `requests.subject_type` / `subject_id` (Stage 7 plan §3.1 row 1). Stage 9 adds subject types EMPLOYEE and PAYROLL_RUN.
- `holidays` (date, name, branch null = all, UNIQUE (date, branch)) — Stage 6 spec §3.
- Ledger kind `TDS_PAYABLE` (Stage 7) — salary TDS uses it with section 192 as a dimension.
- The payouts unique-key widening pattern of Stage 5 (the key gains a line reference) — Stage 9 adds `payouts.payroll_line_id`.

**Plugged in later through registries (no wait):** `registerIncentiveSource(kind, reader)` and `registerPerformanceMeasure(kind, reader)` — Stage 9 builds the 3a / 3b sources (gold loans, top-ups, renewals, purchases, EMI loans, collections at the counter, returned cases); takeovers (Stage 5), collection results and targets (Stage 6) and new investors (Stage 7) register their readers in the integration of whichever stage merges later. Stage 8 reads salary TDS through `registerTdsSource('SALARY', …)` (24Q) and registers the close check "salary payouts awaiting check"; Stage 11 sends payslips (`recordPayslipForSending`); Stage 10 improves expense-bill reading.

## 1. Decisions

| Topic | Decision | Source |
|---|---|---|
| One company | One employer (MMGC). AP / GRC / MAX are not employers; no cost split between them (9#2 dropped). Salary cost is shown per department and per branch. | PO 2 Dec, v6 stage9 item 1 |
| Attendance proof | Check-in and check-out from the app with location + a live selfie, or from a registered office device with the person's own PIN + selfie. | PDF §14, decision 28 Nov, DV 9.052, 9.054 |
| Logins | An employee record may exist before a login (joining checklist first, DV 9.043). HR asks; **the MD creates the login** in Admin → Users and links it to the employee. | PO 2 Dec (general item 8) over DV 9.042 |
| Exit | Marking an exit removes ERP access in the same transaction (`setStaffActive(false)`, sessions revoked); termination or absconding at once; on resignation, gold / cash / sensitive roles lose access at once, others on the last day. The final settlement waits for clearances; access never waits. | PDF §14, §17, DV 9.315–9.318 |
| Salary parts | Per person, HR maintains them (each change through a salary-change approval, 9#6); component definitions are REQUIRED (9#3). Pay format and the 50 % wage rule REQUIRED. | PO v6 stage9 items 2, 3 |
| Incentives | "Calculated automatically from the loans each staff member brought or processed, and added to payroll after approval" — rules per role set by the MD (versioned); credits from real records; a person approves the monthly list. | PDF §14, PO v6 stage9 item 5 |
| Statutory returns | The system makes the PF, ESI, PT and salary-TDS (24Q) files; the CA uploads them; Accounts pays the dues with a second-person check. | PO v6 stage9 item 7 |
| Statutory values | REQUIRED settings with a pre-fill button; never silently assumed. | §0 |
| Approvals | One approval engine (3a workflow) for every pay and HR decision: leave, attendance corrections, on-duty, salary changes, payroll run, incentive list, advances and staff loans, claims, letters, final settlement. Approver "the employee's reporting head" is a new step resolution. | Engineering (one way per case), DV 9.115 |
| Employee vault | `employee_secrets` / `employee_documents`, separate from the customer-scoped Stage 2 tables, using the same crypto helpers and storage. | Engineering (Stage 2 tables are customer-only) |
| Payment modes | Bank transfer, or cash only where 9#31 allows and within `cash.limits`; no cheques. | PO 2 Dec, 9#31 |
| AI | Reads expense bills (amount, date, vendor, GSTIN) as a suggestion; staff confirm every field. Nothing in Stage 9 is decided by AI. | PDF §15, PO 3 Dec |

## 2. Scope (PDF section by section)

### 2.1 Employee records (PDF §14 "Personal details, role, department, branch, reporting line, documents, bank details — all masked and access-controlled")
- **Employee:** running code for everyone (DV 9.011), name, date of birth, gender, present and permanent address, mobile, emergency contact, nominee(s) for PF / gratuity / final dues, previous employers, vehicle and driving licence for field staff (DV 9.012), branch, department, designation, grade, reporting head, joining date, probation end, status JOINING → ACTIVE → NOTICE → EXITED (or ABSCONDED), link to a `staff` login (optional, unique), language for letters and payslips (English until MMGC answers, DV 9.213, 9.332). Never deleted.
- **Vault:** PAN, full Aadhaar (last 4 shown), salary bank account + IFSC, UAN, ESI IP number (DV 9.013) in `employee_secrets` (encrypted, last 4, lookup hash, history kept). Only HR may reveal a full number, with a recorded reason (DV 9.021), at most 20 reveals a day per person (DV 9.022). Salary details are seen by HR and MDs only; Accounts sees only the net pay to be paid (DV 9.020).
- **Documents:** joining documents (DV 9.014) with expiry reminders for driving licence, police verification (3 years), contract end and probation end (DV 9.036); police verification and reference checks for gold / cash roles (DV 9.016, 9.017).
- **Self-service:** staff may change mobile, present address, emergency contact and photo (HR approves); bank account and nominee only through HR (DV 9.023). A bank account change needs the new passbook / cheque in the employee's own name (or joint with the employee first, DV 9.026), HR verifies, an OH or MD approves (DV 9.024); changes within 5 days of the pay date apply next month (DV 9.025).
- **Relatives:** close relatives (spouse, parents, children, siblings — DV 9.028) who are MMGC customers are declared at joining and on change (DV 9.030); used by `staff.asBorrowers` (9#11) and Stage 10 risk signals.
- **Transfers and role changes:** effective date entered by HR; access changes the same moment (DV 9.031); approved by the OH, and an MD for gold, cash, Compliance, Accounts or HR roles (DV 9.032); role grants go through the Owner's permission rules (PO).
- **Company items** given (phone, SIM, keys, ID card, uniform, two-wheeler, cash bag) recorded against the person (DV 9.049).
- **Do-not-rehire** mark with reason, HR and MDs only (DV 9.038). Records kept 8 years after exit; selfies and locations 90 days (DV 9.037, 9.065).

### 2.2 Onboarding (PDF §14 "Joining checklist")
Checklist (DV 9.040: documents, ID card, uniform, keys, training, phone and app set-up, salary bank account); start with documents pending up to 15 days with no gold / cash access (DV 9.015); training recorded before gold / cash functions (DV 9.041); login after the checklist is complete (DV 9.043) — HR asks, the MD creates it (PO). Mid-year joiners declare previous employer's salary and TDS (DV 9.051). Offer and appointment letters signed on the phone screen (DV 9.048). Confirmation: head recommends, OH approves, letter issued, reminder 15 days before probation ends (DV 9.046); probation and notice terms REQUIRED (9#35).

### 2.3 Attendance (PDF §14 "Check-in and check-out from the app with location, or from an office device; late and early reports")
- **Proof:** location + live selfie (decision 28 Nov). The selfie is taken from the camera only (no gallery) with a random on-screen prompt in the frame; HR spot-checks (DV 9.062); no automatic face recognition (§15). Own registered phone only (DV 9.053); a registered office device in kiosk mode accepts each person's own PIN + selfie (DV 9.054). No biometric machine (DV 9.067).
- **Where:** office check-in counts within 100 m of the branch location (DV 9.055) with accuracy better than 150 m, else flagged (DV 9.056); outside → allowed with a reason, head approves or rejects (DV 9.057); "on duty" request for a day outside (DV 9.058); field staff (Field Runners and field Collection, DV 9.060) check in from anywhere with location recorded (DV 9.059), location only at check-in, check-out and tasks (DV 9.061). Branch coordinates are entered by the MD in Settings → Branches; until entered, office check-ins are recorded and flagged "office location not set".
- **Offline:** saved on the phone with its time and location and sent later, flagged if more than 12 hours late (DV 9.066) — reuses the Stage 4 offline queue.
- **Rules:** check-in window 60 minutes before shift, check-out up to 4 hours after (DV 9.068); no lunch punches (DV 9.069); forgotten check-out → shift end, flagged (DV 9.075); late, early, half-day and absent thresholds and pay effect REQUIRED (`hr.lateRules`, 9#22); corrections by the head, 3 a month, more need the OH (DV 9.076), up to 3 days back (DV 9.077); month locked on the 2nd, later fixes go to next month (DV 9.078); heads get daily reports at 11:00, OH a weekly summary (DV 9.085); not checked in 30 minutes after shift start → head alerted (DV 9.086).

### 2.4 Shifts and rosters (PDF §14 "Shift patterns for counter, locker and field staff")
Shift times, weekly off, Saturday rule, hours per week, women-after-hours rule REQUIRED (`hr.workingTime`, 9#21). Heads plan weekly rosters (DV 9.094), published 3 days ahead (DV 9.095), swaps approved by the head (DV 9.096). Roster warnings: fewer than two Locker staff on a shift (gold hand-overs need two people, DV 9.091), fewer than two Accounts staff (payments need two people, DV 9.092), Counter 1 and Appraisal 1 per shift (DV 9.093). `staffOnDuty(db, branchId, role, at)` is exported for other stages.

### 2.5 Leave and holidays (PDF §14 "Leave types and balances, requests and approvals from the phone, holiday calendar")
- Leave types, days, year, credit, usable-after, carry-over and encashment REQUIRED (`hr.leaveTypes`, 9#24); loss-of-pay rules REQUIRED (`hr.lopRules`, 9#25); overtime and holiday work REQUIRED (`hr.overtime`, 9#23).
- Balances are an append-only leave ledger (credit, use, lapse, encash, opening, adjustment). Pro-rata for mid-year joiners (DV 9.103) rounded to half days (DV 9.104); half days allowed (DV 9.109); types may be joined (DV 9.110); casual leave at most 3 days at a time (DV 9.111); notice 1 day casual / 7 days earned / sick on the day (DV 9.112); late application within 3 days of return (DV 9.113); medical certificate after 2 sick days (DV 9.114); maternity per the Maternity Benefit Act (DV 9.124); no leave during notice (extends it, DV 9.126); holidays inside leave not counted (DV 9.127); balances start at go-live from HR's figures (DV 9.128, S9-Q4).
- Approval chain: staff → head; heads → OH; OH → an MD; MDs record only (DV 9.115); 24 hours without action → next level (DV 9.116); cancellation by the employee before it starts, then the head (DV 9.117); warning when more than one Locker or Accounts person, or more than a third of a team, is away (DV 9.118); no blocked days (DV 9.119).
- **Holidays:** one calendar (the shared `holidays` table), same for all branches with per-branch rows possible (DV 9.130); HR adds, an MD approves (DV 9.134); office fully closed on holidays (DV 9.133).

### 2.6 Payroll (PDF §14 "Salary structures; PF, ESI, professional tax and TDS; monthly payroll run with approvals; payslips on the app and by WhatsApp"; diagram "Payroll · 3 sources, 1 monthly run")
The three sources are attendance (with leave), incentives and advances / claims; one monthly run.
- **Salary structure** per person, versioned with an effective date (PO item 2): components from `payroll.components` (9#3: how worked out, PF / ESI / LOP / taxable flags, monthly or yearly, DA rule), pay format and the 50 % wage rule (`payroll.payFormat`, PO item 3), phone allowance (`payroll.phoneAllowance`, general#26). Mid-month change: old pay before, new after (DV 9.150). Changes through SALARY_CHANGE approval per `payroll.salaryChangeApprovals` (9#6); increments, arrears and rating weights per `payroll.increments` (9#7).
- **Run:** attendance locked on the 2nd, HR prepares by the 3rd, OH reviews by the 4th, MD approves by the 5th (DV 9.187); chain and pay date REQUIRED (`payroll.approvals`, 9#30). The run computes for each person: paid days and LOP per `payroll.dayPay` (9#5) and `hr.lopRules`; earnings; overtime; incentive (approved list, §2.7); claims (approved, §2.8); arrears / recoveries from late approvals (DV 9.191); joiners after the lock paid next month (DV 9.192); deductions — PF (`payroll.pf`, 9#26), ESI (rates in `payroll.statutoryRates`, ESI rule DV 9.168), PT and LWF (`payroll.ptLwf`, 9#27), TDS (§2.6.1), advance and loan recovery, insurance recovery (`payroll.insurance`, 9#10), security deposit (`payroll.securityDeposit`, 9#12); employer PF, EDLI, admin charges and ESI (DV 9.164); bonus when due (`payroll.bonus`, 9#8); gratuity provision only if `payroll.gratuity` says so (S9-Q1).
- **Checks before approval:** anyone below the minimum wage for their category → approval refused until fixed (DV 9.141; wages in `payroll.statutoryRates`); net pay changed more than 10 % from last month → flagged with the reason (DV 9.189); total deductions above the cap per REQUIRED `payroll.deductionCap` (DV 9.197, 9.198 suggested: cap at 50 % of wages, rest carried); open items listed and carried, nothing else blocks (DV 9.190).
- **Rounding:** REQUIRED `payroll.rounding` (DV 9.145 suggested: parts to the paisa, net pay to the rupee; PF / ESI by their own rules).
- **Reopen:** only an MD, with a reason, before payment; after payment fixes go into next month (DV 9.193). Off-cycle runs (advance, final settlement, correction) with the same approvals (DV 9.196).
- **Paying:** per `payroll.paymentMode` (9#31: bank transfer, or some cash up to a cap; one paying bank account; part payment if funds are short — MD decides or no). One 3a payout per person (purpose SALARY, beneficiary EMPLOYEE, verified `employee_secrets` bank account), Accounts prepares, another person checks (PDF §13.1 two-person rule); a bank payment list (Excel) for net-banking upload (DV 9.201). A returned transfer: Accounts records it, HR fixes details, re-paid with a new two-person check (DV 9.206). Salary bill on pay day appears in the Stage 7 cash forecast once merged (DV 9.208).
- **Posting:** one journal per run (DV 9.200): salary expense by department and branch, PF / ESI / PT / LWF payable, TDS payable, net salary payable; each payment clears the payable. Ledger names mapped by the CA in Stage 8's export mapping.
- **Payslips:** PDF in the app with download / print (DV 9.209), password = date of birth (DV 9.210), showing leave balances, year-to-date, incentive breakdown, loan balance, paid and LOP days, UAN / ESI no., bank last 4 (DV 9.211); all months while employed, 12 months after exit through HR (DV 9.215); salary certificates through HR, signed (DV 9.216). WhatsApp delivery arrives with Stage 11 (`recordPayslipForSending`).
- **Statutory files** (PO item 7): PF ECR, ESI monthly contribution file, PT statement, salary-TDS data for 24Q (through Stage 8's TDS register), statutory wage / attendance / leave registers (DV 9.183). The CA uploads; Accounts pays each due as a two-person payout (purpose STATUTORY_DUES).

#### 2.6.1 Income tax on salary
Regime chosen per person, the law's default (new regime) if none (DV 9.174); slabs, deductions, rebate and cess REQUIRED per financial year (`payroll.incomeTax`, CA), with the monthly method REQUIRED (DV 9.175 suggested: projected on fixed salary, tax on incentive in the month paid); declarations in April, proofs by January (DV 9.176); perquisite tax on staff benefits and the Form 16 source REQUIRED (`payroll.perquisites`, PO item 6).

### 2.7 Incentives (PDF §14 "Calculated automatically from the loans each staff member brought or processed, and added to payroll after approval"; §2.3 "disputes over incentives")
- Rules per role, versioned, set by the MD (PO item 5): who gets credit (`incentives.attribution`, 9#14), base, counted business, rates and slabs (`incentives.base`, 9#15), reductions and counting point (`incentives.counting`, 9#16), collection incentive (`incentives.collection`, 9#17), minimum / cap / team (`incentives.limits`, 9#18), clawbacks (`incentives.clawbacks`, 9#19), list approval, amount changes, rule changes and pay timing (`incentives.approvals`, 9#20). Incentive on own or relatives' loans per `staff.asBorrowers` (9#11).
- **Credits** are written from real records through `registerIncentiveSource`: Stage 9 builds GOLD_LOAN, TOP_UP, RENEWAL, GOLD_PURCHASE, EMI_LOAN and COUNTER_COLLECTION sources from 3a / 3b; TAKEOVER (Stage 5, S5-Q5), COLLECTION_RESULT (Stage 6 targets 6#26) and NEW_INVESTOR (Stage 7) register later. Each credit names its source record, so every amount is explained (PDF §5.3).
- "Brought by" changes: the OH with a reason, before that month's list is approved (DV 9.230). Staff see their own estimate during the month, marked "estimate until approved" (DV 9.250); questions within 7 days, settled by an MD (DV 9.253).
- The monthly list goes through INCENTIVE_LIST approval; approved amounts enter that month's payroll. Clawbacks recover from the next incentive, then the final settlement (9#19). Outside referral partners are paid by Accounts as vendors (DV 9.257, Stage 8), not here.

### 2.8 Advances, staff loans and expense claims (PDF §14 "Recorded, approved and recovered through payroll"; "Submitted with a photo of the bill, approved, and paid with payroll")
- **Advances and staff loans:** limits and terms REQUIRED (`staffLoans.limits`, 9#32), approvals and waivers REQUIRED (`staffLoans.approvals`, 9#33); paid like any payment, two people (DV 9.271); staff sign an undertaking for salary deduction (DV 9.274); early repayment any time, receipted by Accounts (DV 9.270); recovery schedule feeds payroll; deduction cap respected.
- **Expense claims:** rates, limits, approvers and payment timing REQUIRED (`expenses.claims`, 9#34). Bill photo required except below ₹100 with a note (DV 9.281); the AI reads amount, date, vendor and GSTIN as a suggestion and the claimant confirms each field (PDF §15); the same bill twice or a bill already paid from petty cash is blocked (DV 9.282); company GSTIN on bills above ₹1,000 (DV 9.283); submitted within 30 days (DV 9.284); one resubmission within 7 days (DV 9.286); bills-based claims not taxable, fixed allowances through salary (DV 9.289); paid with payroll unless 9#34 says sooner.

### 2.9 Performance (PDF §14 "Measured from real work: cases handled, turnaround time, collection results, quality (returned cases)")
Monthly scorecard + yearly review (DV 9.291); measures, weights and targets per role REQUIRED (`performance.scorecards`, 9#43 — DigitalVetri sends a draft per role); measures read through `registerPerformanceMeasure` (cases handled and returned cases from workflow history, turnaround in working hours only — DV 9.303; collection results from Stage 6 later). Yearly rating by head then OH with a self-review (DV 9.304), scale 1–5 (DV 9.305); staff see their own only (DV 9.307); warnings and improvement plans recorded (DV 9.309); no recognition awards (DV 9.310). Rating → increment per `payroll.increments` (9#7). Sexual-harassment complaints are handled outside the system (DV 9.185).

### 2.10 Onboarding and exit (PDF §14 "On exit, ERP access is removed the same moment"; §17 "Access is removed the moment a staff member is marked as leaving")
- Resignation in the app plus a signed letter (DV 9.311); probation and notice REQUIRED (9#35); marked by HR, the OH or an MD (DV 9.315); access removal per §1.
- **Clearance** before settlement (DV 9.318, 9.321): department head, Locker (no gold held — Stage 4 lots and open hand-overs), Accounts (no cash or advances), IT (phone, access), HR; company items returned (DV 9.049); open cases, followed customers and promises move to a person the head chooses, the head holds them meanwhile (DV 9.320); for Locker, Appraisal or Field Runner leavers a surprise audit of every lot they held in the last 30 days (DV 9.328, Stage 4 audit service).
- **Final settlement:** items and days REQUIRED (`hr.finalSettlement`, 9#36); gratuity per `payroll.gratuity` (S9-Q1); HR prepares, an MD approves, Accounts pays with a second check (DV 9.324). Absconding after N days, pay held, gold or cash they held frozen (`hr.absconding`, 9#37). PF exit date recorded (DV 9.326); short exit interview (DV 9.327).

### 2.11 Letters (PDF §14 "Offer, appointment, relieving and experience letters generated from templates")
Templates written by DigitalVetri, HR edits, an MD approves, every version kept (DV 9.338); fields filled automatically (DV 9.331); reference HR/<year>/<number> (DV 9.336); offer, appointment, termination and warning letters need MD approval, others HR issues (DV 9.334); PDF in the app, printed signed copy for appointment and relieving (DV 9.337); signer and letterhead REQUIRED (`hr.letterSigner`, S9-Q2) — unset → "unsigned draft", never issued.

### 2.12 Staff as borrowers and security deposits
Whether staff and their close relatives may take MMGC loans, and on what terms, REQUIRED (`staff.asBorrowers`, 9#11): Stage 9 registers a check in 3a's request raise (a hook) that refuses, or requires another staff member at every step, per the setting. Security deposits or guarantors for gold / cash staff REQUIRED (`payroll.securityDeposit`, 9#12), refunded after clearance.

## 3. Data model (Stage 9 contracts; provisional migrations 0040 DDL / 0041 guards / 0042 integration reserved)

**Shared pieces** (create if not on main yet, per §0.1): `requests.subject_type` / `subject_id` (+ EMPLOYEE, PAYROLL_RUN); `holidays`; ledger kind TDS_PAYABLE.

**Workflow:** request types LEAVE, ATTENDANCE_CORRECTION, ON_DUTY, SHIFT_SWAP, HOLIDAY_WORK, SALARY_CHANGE, TRANSFER, PAYROLL_RUN, PAYROLL_REOPEN, INCENTIVE_LIST, INCENTIVE_CHANGE, STAFF_ADVANCE, STAFF_LOAN, STAFF_LOAN_WAIVER, EXPENSE_CLAIM, HR_LETTER, FINAL_SETTLEMENT, EMPLOYEE_BANK_CHANGE, HOLIDAY_CHANGE. New approver resolution REPORTING_HEAD (from `employees.reporting_head_id`, falling back to the department head). Placeholder chains; amount limits read from REQUIRED settings.

| Table | Purpose / key guards |
|---|---|
| `employees` | code (counter `employee.code`), `staff_id` UNIQUE nullable, personal fields, branch, department, designation, grade, `reporting_head_id`, joining / probation / confirmation / exit dates, status forward only (trigger), language, do-not-rehire (+ reason); never deleted |
| `employee_secrets` | kind PAN / AADHAAR / BANK_ACCOUNT / UAN / ESI_IP, ciphertext (`vaultAad(employeeId, kind)`), last4, lookup hash, superseded_at; BANK_ACCOUNT `verified_by <> added_by` |
| `employee_documents` | type, storage key, expiry, verified by, version; append-only versions |
| `employee_nominees`, `employee_relatives`, `employee_assets` | nominees with shares (Σ = 100 %); declared relatives (customer id when known); items issued / returned |
| `employee_history` | append-only: TRANSFER, ROLE_CHANGE, SALARY_CHANGE, STATUS_CHANGE with effective date and request id |
| `onboarding_items` | checklist per employee: item, done by, at |
| `registered_devices` | staff phone (one per person) or OFFICE device (branch), registered by IT_ADMIN, revoked at |
| `attendance_events` | append-only: CHECK_IN / CHECK_OUT, device time, received at, lat / long / accuracy, selfie key, device, source APP / OFFICE_DEVICE, geofence result, flags (LATE_SYNC, OUTSIDE, LOW_ACCURACY, AUTO_CHECKOUT) |
| `attendance_days` | per employee per date: status, late / early minutes, worked minutes, source events, version; locked after the month lock (trigger refuses changes; fixes go to next month) |
| `shift_patterns`, `rosters`, `roster_assignments` | versioned rosters, published at |
| `leave_ledger` | append-only: employee, leave type, entry CREDIT / USE / LAPSE / ENCASH / OPENING / ADJUST, days (half-day units), request id; balance never negative unless the type allows (deferred check) |
| `leave_requests` | employee, type, from / to, half days, request id, status |
| `salary_structures` | versioned per employee: components snapshot, pay format, effective from, request id; append-only |
| `payroll_runs` | month, kind MONTHLY / OFF_CYCLE, status DRAFT → PREPARED → REVIEWED → APPROVED → PAYING → PAID (REOPENED only before PAYING, MD), version, settings versions used |
| `payroll_lines` | append-only per run version: employee, paid / LOP days, earnings jsonb, deductions jsonb, employer contributions jsonb, incentive, claims, recoveries, TDS, net paise, explain jsonb; UNIQUE (run, version, employee) |
| `payslips` | line, generated document, password hint kind, sent at |
| `tax_declarations` | employee, FY, regime, items, proofs, verified by |
| `statutory_files` | month, kind PF_ECR / ESI / PT / TDS_24Q / REGISTER, file, generated at, uploaded by CA (recorded), paid payout id |
| `incentive_rule_versions` | role, rule jsonb, effective from (1st of a month), approved by (MD) ; append-only |
| `incentive_credits` | append-only: employee, source kind, source id, month, base paise, amount paise, rule version, status ESTIMATE → FINAL, clawback of (credit id); UNIQUE (source kind, source id, employee, kind) |
| `incentive_lists` | month, status, request id; `incentive_disputes` |
| `scorecards`, `performance_reviews`, `hr_warnings` | monthly measures + score (rule version), yearly review steps, warnings / plans |
| `staff_advances` + `staff_advance_schedule` | kind ADVANCE / LOAN, amount, interest bps, instalments, payout id; schedule append-only |
| `expense_claims` + `expense_claim_lines` | category, amount, km, bill document, AI suggestion id, bill hash; UNIQUE bill hash (vendor + bill no. + amount) among non-rejected lines |
| `security_deposits` | employee, amount, recovery plan, refunded payout id |
| `exit_cases` + `exit_clearances` | kind RESIGNATION / TERMINATION / ABSCONDING / DEATH / RETIREMENT, dates, access_removed_at (set once), clearance per department, settlement request |
| `hr_letters` | ref (counter `hr.letterRef`), kind, template version, request id, signed at (on screen), document |

**Ledger (enums only grow):** account kinds SALARY_EXPENSE (expense; dims department, branch), SALARY_PAYABLE (liability), STATUTORY_PAYABLE (liability; dim PF / ESI / PT / LWF), TDS_PAYABLE (shared; section 192), STAFF_ADVANCE (asset), STAFF_EXPENSE (expense), INCENTIVE_EXPENSE (expense), STAFF_DEPOSIT (liability), GRATUITY_PROVISION (liability; used only if `payroll.gratuity` provisions); txn kinds PAYROLL_ACCRUAL, SALARY_PAYMENT, STATUTORY_PAYMENT, STAFF_ADVANCE_OUT, STAFF_ADVANCE_RECOVERY, EXPENSE_CLAIM, FINAL_SETTLEMENT (one posting per source). Payout purposes SALARY, STAFF_ADVANCE, EXPENSE_CLAIM, FINAL_SETTLEMENT, STATUTORY_DUES; beneficiary type EMPLOYEE; `payouts.beneficiary_employee_secret_id` and `payouts.payroll_line_id` (the unique key gains the line, Stage 5 pattern); the `payouts_beneficiary` CHECK widened.

**Loans (3a, one column):** `loans.brought_by_staff_id` (nullable; set at booking when `incentives.attribution` uses "brought by"; old loans null) — reported as a contract change to 3a.

## 4. Flows

1. **Join:** HR creates the employee → checklist, documents, vault, nominees → MD creates the login and links it (PO) → device registered → training recorded → gold / cash permissions only when the checklist and checks are done.
2. **Day:** check-in (phone or office device; selfie + location; offline queue) → day status derived → late / absent alerts to the head → corrections and on-duty via approvals.
3. **Leave:** apply on the phone → chain (head / OH / MD) → ledger USE → day status LEAVE.
4. **Month end:** attendance lock (2nd) → incentive list built from credits → INCENTIVE_LIST approval → HR prepares the run → checks (minimum wage, 10 % change, deduction cap) → OH reviews → MD approves → payroll journal → Accounts prepares one payout per person, another person checks → payslips generated → statutory files → CA uploads → statutory dues paid by two people.
5. **Advance / loan / claim:** request → approval → payout (advance) or payroll line (claim) → recovery schedule in payroll.
6. **Exit:** marked → access removed at once (per §1) → handovers of cases → clearances (custody check, audit for gold roles) → settlement computed → MD approves → two-person payment → relieving / experience letters.

## 5. Screens (nav section **HR**; staff self-service under **Me**; phone-first)

Me: `/me/attendance` (check in / out with camera and location; offline badge) · `/me/leave` · `/me/payslips` · `/me/incentive` (own estimate) · `/me/claims` · `/me/scorecard` · `/me/profile` (self-service changes).
HR: `/hr` (today: present / late / absent, approvals waiting, expiring documents) · `/hr/employees`, `/hr/employees/[code]` (tabs: profile, documents, salary, attendance, leave, advances, incentives, letters, history) · `/hr/onboarding` · `/hr/attendance` (team day view, corrections) · `/hr/attendance/device` (office kiosk) · `/hr/rosters` · `/hr/holidays` · `/hr/leave` · `/hr/payroll`, `/hr/payroll/[month]` (run, lines with explain, checks, approve, bank list, statutory files) · `/hr/incentives` (rules per role, monthly list, disputes) · `/hr/performance` · `/hr/advances` · `/hr/claims` · `/hr/exits`, `/hr/exits/[id]` · `/hr/letters` · `/hr/reports`. Accounts: salary payouts in the 3a payout queue (net pay and bank last 4 only). Settings section **HR & payroll** (one slot per track). Every amount opens its explanation (PDF §5.3).

## 6. Permissions (role lists are proposals the controller confirms)

| Permission | Roles |
|---|---|
| `me.*` (own attendance, leave, payslips, incentive, claims, scorecard) | every staff login |
| `hr.view` / `hr.manage` (employees, onboarding, documents, letters, rosters, holidays) | HR_ADMIN, MD (view also OH) / HR_ADMIN |
| `hr.reveal` (full PAN / Aadhaar / account) | HR_ADMIN only (DV 9.021), limit 20 a day |
| `salary.view` | HR_ADMIN, MD (DV 9.020); ACCOUNTS sees net pay to be paid only |
| `attendance.team` / `leave.team` | department heads (flag) for their team, OH, HR_ADMIN |
| `payroll.prepare` / `payroll.review` / `payroll.approve` | HR_ADMIN / OH / MD (DV 9.187; chain per `payroll.approvals`) |
| `payroll.pay` | ACCOUNTS (preparer ≠ checker, 3a) |
| `statutory.files` | HR_ADMIN, ACCOUNTS (CA reads through Stage 8's CA login) |
| `incentives.rules` | MD (PO item 5) · `incentives.list.prepare` HR_ADMIN · approval via chain |
| `performance.rate` | department heads, OH (DV 9.304) |
| `exit.mark` | HR_ADMIN, OH, MD (DV 9.315) |
| `hr.export` | HR_ADMIN, MD (DV 9.345), every export recorded |
| `devices.register` | IT_ADMIN |
| `hr.settings` | MD (one MD alone, PO 2 Dec) |

Two-person rules (service + DB): salary and every Stage 9 payout preparer ≠ checker; employee bank account adder ≠ verifier; nobody approves their own leave, claim, advance, salary change or settlement (raiser ≠ approver, and the subject employee's own staff id is never an approver — trigger); HR's own pay, leave and claims approved by the person set in `payroll.salaryChangeApprovals` (9#6).

## 7. Settings

| Key | Shape | Kind | Source | While unset |
|---|---|---|---|---|
| `payroll.components` | list: name, method FIXED / PERCENT_OF_BASIC / BALANCING, PF?, ESI?, LOP?, taxable?, MONTHLY / YEARLY, grade or per person, DA rule NONE / FIXED / TN_NOTIFICATION | REQUIRED | 9#3, PO item 2 | no salary structure can be saved; item |
| `payroll.payFormat` | GROSS / CTC / TAKE_HOME + 50 % wage-rule handling | REQUIRED | PO item 3 | structures refused |
| `payroll.dayPay` | divisor MONTH_DAYS / 30 / 26; LOP parts ALL / MARKED; weekly-off paid YES / SANDWICH_RULE | REQUIRED | 9#5 | payroll run refused |
| `payroll.salaryChangeApprovals` | staff: MD / OH up to % then MD; MDs on payroll; OH by MD; HR's own approver | REQUIRED | 9#6 | SALARY_CHANGE chain refuses to start |
| `payroll.increments` | month, arrears YES / NO, rating → % table or MD each, weights (measured / judgement) | REQUIRED | 9#7 | increments refused; reviews still recorded |
| `payroll.bonus` | % (8.33–20), timing, above ₹21,000 rule, festival advance | REQUIRED | 9#8 | bonus not computed; item |
| `payroll.insurance` | none / MMGC pays / recovered ₹; staff outside ESI; maternity top-up | REQUIRED | 9#10 | no insurance line; item |
| `staff.asBorrowers` | NO / YES_OTHER_STAFF_HANDLES / STAFF_TERMS (rate, limit); incentive on own loans | REQUIRED | 9#11 | loans to declared staff / relatives refused |
| `payroll.securityDeposit` | none / deposit ₹ + months / guarantor / both; interest; refund days | REQUIRED | 9#12 | no deposit line |
| `incentives.attribution` | new loan BROUGHT_BY / RAISER; top-up / renewal ORIGINAL / HANDLER / SPLIT %; brought vs processed %; reassignment | REQUIRED | 9#14 | credits not written; item |
| `incentives.base` | per role: base, counted business, rate per type, slabs | REQUIRED | 9#15, PO item 5 | credits not written |
| `incentives.counting` | special schemes, auto-approved top-ups, counting point | REQUIRED | 9#16 | credits not written |
| `incentives.collection` | % of overdue / ₹ per account / collected ÷ due; UPI self-payment counts; waived counts | REQUIRED | 9#17 | no collection credits |
| `incentives.limits` | minimum per role, cap, team incentive | REQUIRED | 9#18 | list refused |
| `incentives.clawbacks` | sent back, gold mismatch, complaint, overdue / early close rules, recovery order | REQUIRED | 9#19 | list refused |
| `incentives.approvals` | list chain, who may change an amount, rule-change start, monthly / quarterly | REQUIRED | 9#20 | INCENTIVE_LIST chain refuses to start |
| `hr.workingTime` | office hours, shifts, weekly off, Saturday, hours per week, optional holidays, holiday on weekly off, women after hours | REQUIRED | 9#21 | rosters refused; check-ins recorded without late marks |
| `hr.lateRules` | late after min, marks → half-day cut or report only, early = late, permission, half / absent thresholds | REQUIRED | 9#22 | lateness reported only, no pay effect |
| `hr.overtime` | none / × hourly after min / comp-off; hourly basis; holiday work; night allowance | REQUIRED | 9#23 | no overtime pay |
| `hr.leaveTypes` | per type: days, year JAN_DEC / APR_MAR, monthly / day-1 credit, usable after, carry-over, encashment basis | REQUIRED | 9#24 | leave requests refused; item |
| `hr.lopRules` | absent without leave, no balance, sandwich rule, comp-off lapse | REQUIRED | 9#25 | payroll run refused |
| `payroll.pf` | employee / employer full or capped at ₹15,000; excluded staff; PF / ESI on incentive, OT, arrears, encashment; VPF | REQUIRED (CA) | 9#26 | payroll run refused |
| `payroll.ptLwf` | PT half-yearly / monthly, local body; LWF amounts and month or N/A | REQUIRED (CA) | 9#27 | payroll run refused |
| `payroll.approvals` | chain HR → OH → MD → Accounts or HR → MD → Accounts; hold / release by; pay day, holiday rule | REQUIRED | 9#30 | PAYROLL_RUN chain refuses to start |
| `payroll.paymentMode` | BANK / some CASH (who, cap ₹); paying bank account; part payment when short NO / MD_DECIDES | REQUIRED | 9#31 (one company) | salary payouts refused |
| `staffLoans.limits` | advance % and months; loan ₹ or × salary, months, interest, eligibility, guarantor, recovery max %, skips, one at a time | REQUIRED | 9#32 | advances / loans refused |
| `staffLoans.approvals` | approve: OH up to ₹ then MD / MD always; waive: MD with reason / both MDs / never | REQUIRED | 9#33 | chains refuse to start |
| `expenses.claims` | rates (km, food, travel, mobile, stay), grade limits, travel advance, approvers by amount, payment timing | REQUIRED | 9#34 | claims refused |
| `hr.probationNotice` | probation months / extension, probation limits, notice days, unserved notice, pay in lieu | REQUIRED | 9#35 | confirmations and exits wait; item |
| `hr.finalSettlement` | days, included items, uncovered dues, deceased staff payee | REQUIRED | 9#36 | settlements refused |
| `hr.absconding` | days, hold months, gold / cash frozen and MD hand-over | REQUIRED | 9#37 | absconding cannot be marked (exit as termination only) |
| `performance.scorecards` | per role: measures, weights %, monthly targets | REQUIRED | 9#43 | scorecards show raw measures without a score |
| `payroll.phoneAllowance` | none / ₹ a month for roles | REQUIRED | general#26 | no allowance line |
| `payroll.perquisites` | perquisite valuation on staff benefits; Form 16 source | REQUIRED (CA) | PO item 6 | perquisites not taxed; TDS run refused while any benefit exists |
| `payroll.gratuity` | PAY_ON_EXIT_AS_LAW / INSURANCE_POLICY; fixed-term after 1 year; rejoin counts; monthly provision YES / NO (DV 9.156 suggested) | REQUIRED (CA) | S9-Q1 | settlements refused; no provision |
| `hr.letterSigner` | signer staff, letterhead file, logo | REQUIRED | S9-Q2 | letters print "unsigned draft", not issued |
| `payroll.statutoryRates` | PF, EDLI, admin, ESI rates and wage ceiling, minimum wages by category, effective dates, notification ref | REQUIRED (CA; pre-fill button) | DV 9.141, 9.164, 9.168 | payroll run refused |
| `payroll.incomeTax` | per FY: slabs (both regimes), standard deduction, rebate, cess, monthly method (DV 9.175 suggested) | REQUIRED (CA; pre-fill button) | DV 9.174, 9.175 | TDS not computed; payroll approval refused |
| `payroll.deductionCap` | cap % of wages (DV 9.197 / 9.198 suggested 50 %), carry rule | REQUIRED | DV 9.197, 9.198 | payroll run refused |
| `payroll.rounding` | parts paisa / rupee; net nearest rupee / paisa (DV 9.145 suggested) | REQUIRED | DV 9.145 | payroll run refused |
| `attendance.rules` | radius 100 m, accuracy 150 m, window −60 / +240 min, late-sync 12 h, auto check-out, corrections 3 / month, 3 days back, lock day 2, head alert 30 min, reports 11:00 | DV default | DV 9.055–9.086 | — |
| `leave.procedure` | pro-rata, half-day rounding, CL max 3, notice days, medical after 2, escalate 24 h, team-absence warning | DV default | DV 9.103–9.119 | — |
| `payroll.calendar` | lock 2nd, prepare 3rd, review 4th, approve 5th, net-change flag 10 % | DV default | DV 9.187, 9.189 | — |
| `roster.minimums` | Locker 2, Accounts 2, Counter 1, Appraisal 1; publish 3 days ahead | DV default | DV 9.091–9.095 | — |
| `hr.records` | retention 8 years, selfies / locations 90 days, reveal limit 20 / day, payslips 12 months after exit | DV default | DV 9.022, 9.037, 9.065, 9.215 | — |
| `claims.rules` | bill below ₹100 with note, GSTIN above ₹1,000, 30 days, one resubmission in 7 days | DV default | DV 9.281–9.286 | — |

The Settings page groups these under **HR & payroll**; every REQUIRED key raises `hr.settingsMissing` (one item per key, closed when saved). One MD saves alone; the change is live at once and audited (PO 2 Dec). Statutory keys record the CA's note with the saved value.

## 8. Action items and alerts
`hr.settingsMissing` · `hr.joiningIncomplete` (15 days, DV 9.015) · `hr.documentExpiring` · `hr.probationEnding` (15 days) · `attendance.notCheckedIn` (head, 30 min) · `attendance.outsideArea` · `attendance.lateSync` · `attendance.correctionToApprove` · `roster.belowMinimum` (OH) · `leave.toApprove` (via workflow) · `leave.teamAbsence` · `payroll.stepDue` (calendar) · `payroll.checkFailed` (minimum wage, deduction cap) · `payroll.netChange` · `payroll.payoutsToCheck` · `payroll.transferReturned` · `statutory.fileReady` · `statutory.dueToPay` · `incentive.listDue` · `incentive.dispute` · `advance.toApprove` · `claim.toApprove` · `claim.duplicateBill` · `exit.clearancePending` · `exit.goldHeld` · `exit.absconding` · `letter.toApprove` · `hr.revealLimitReached`. Channels: app; urgent ones to the OH and MDs by `wa.me` until Stage 11.

## 9. Worker jobs (IST; cadences are operational)
`attendance-auto-checkout` 23:30 · `attendance-not-checked-in` every 15 min 08:00–12:00 · `attendance-daily-report` 11:00 · `attendance-month-lock` 00:30 on the 2nd · `leave-accrual` 00:45 on the 1st (and day 1 per type) · `leave-escalate` hourly · `payroll-calendar` 07:00 daily · `incentive-credits` 02:30 nightly (writes / refreshes ESTIMATE credits) · `hr-document-expiry` 06:20 · `hr-media-purge` 03:40 (selfies and locations after 90 days) · `exit-watch` 07:10 (absconding days, clearance reminders).

## 10. Documents (wording by DigitalVetri, English first, Tamil only if MMGC asks — DV 9.213, 9.332; the MD approves; "DRAFT wording" until approved)
Offer, appointment, confirmation, increment, transfer, warning, relieving and experience letters; payslip (password = date of birth); salary certificate; advance / loan undertaking; full and final settlement statement; exit clearance form; statutory registers (wages, attendance, leave — DV 9.183). All through the `document_jobs` outbox and template versions with MD approval.

## 11. Reports and dashboard tiles
Salary register; bank payment list (Excel); PF, ESI, PT and TDS summaries; salary cost by department and branch (the kept part of 9#2); comparison with last month; headcount, joiners, leavers (DV 9.201); MDs' monthly HR summary on the 5th — headcount, salary cost by department, overtime and comp-off, absence and late trends, incentives paid, advances outstanding (DV 9.344); attendance and late reports; leave balances; incentive by person and source; performance scorecards. Excel export by HR and MDs, every export recorded (DV 9.345). Tiles on the Stage 6 dashboard once merged: today's attendance, payroll status, advances outstanding.

## 12. Gate — "A test payroll equals the last actual payroll"
1. **Fixture:** MMGC's last 3 months' payroll with attendance, leave and challans (S9-Q3) entered as structures, attendance and leave; the run reproduces each person's components, deductions and net pay exactly (to the paisa, or to the rupee where `payroll.rounding` rounds net pay). If S9-Q3 has not arrived, the gate runs on DigitalVetri's worked-example payroll and the first live month runs in parallel with the old way, paid only after both match (DV 9.357).
2. Worked examples (arithmetic in comments) for every option of `payroll.dayPay`, `hr.lopRules`, `payroll.pf`, `payroll.ptLwf`, `payroll.bonus`, `payroll.gratuity`, `payroll.deductionCap`, `payroll.rounding`, `payroll.incomeTax` (both regimes, projection method), overtime, leave pro-rata and encashment, arrears and mid-month changes, incentive slabs and clawbacks.
3. **Exit:** marking an exit removes access in the same transaction (a session open before it is refused on its next request) — service and E2E.
4. **Two people:** salary, advance, claim, settlement and statutory payouts preparer ≠ checker; bank account adder ≠ verifier; no self-approval — service and DB as the app user.
5. Ledger balanced; payroll journal equals the payroll lines; one posting per source.
6. Attendance: offline check-in sync, outside-area flag, month lock refuses changes (DB).
7. Typecheck, lint, all tests, web build, CI green; E2E journey at 6 viewports with axe (no serious / critical).

## 13. Out of scope / later stages
Payslips and HR messages on WhatsApp (Stage 11); TDS certificates (Form 16 issue) and the TDS return filing view (Stage 8 register, from Stage 9 data); paying referral partners and consultants (Stage 8 vendors, DV 9.008, 9.257); agency staff (vendors, DV 9.009); AI accuracy for bills beyond the Stage 2 reader (Stage 10); automatic face match of selfies (not built, §15); internal committee complaints (outside the system, DV 9.185); employee cost split between AP / GRC / MAX (PO: one company).

## 14. Depends on MMGC's answers

| Question | What may change | Built as |
|---|---|---|
| S9-Q1 gratuity | settlement amount, provision | `payroll.gratuity` |
| S9-Q2 HR policy, letterhead, letter signer | letter templates, signer | templates + `hr.letterSigner` |
| S9-Q3 last 3 months' payroll, attendance, challans | gate fixture; statutory file formats checked against real challans | test fixtures only |
| S9-Q4 opening balances per person | leave, advances, year-to-date salary / PF / ESI / PT / TDS, declarations, service dates | opening-balance screen + Excel template (track G) |
| General Q1 files (staff list) | employees and logins | employee Excel import (track A) |

Every settings-list item (9#3 … 9#43, general#26) is a REQUIRED setting the MD fills in the app. No answer requires a schema change.

## 15. Decided overnight — for the PO to check
1. 9#2 dropped (one company, no employer split); only the per-department cost view kept, as a report — no setting.
2. Statutory rates, minimum wages and income-tax slabs are REQUIRED settings with a "fill with this year's values" button; nothing saved until HR / an MD confirms with the CA's note — `payroll.statutoryRates`, `payroll.incomeTax`.
3. Deduction cap and net-pay rounding moved from DV defaults to REQUIRED (they change pay) — `payroll.deductionCap`, `payroll.rounding`.
4. Employee secrets and documents live in new tables `employee_secrets` / `employee_documents` with the Stage 2 crypto helpers, because Stage 2's vault is customer-only — engineering.
5. The MD creates every staff login (PO general item 8) instead of DV 9.042's HR → IT Admin → MD — no setting.
6. Selfie checks are camera-only with a random prompt and HR spot checks; no automatic face recognition of staff (no lawyer's view yet) — `attendance.rules`.
7. Branch coordinates are entered by the MD; until then office check-ins are recorded and flagged, not refused — `attendance.rules`.
8. Leave, attendance corrections, on-duty and shift swaps use the 3a workflow with a new approver resolution REPORTING_HEAD — engineering.
9. Salary payouts are one 3a payout per person with `payouts.payroll_line_id` in the unique key (Stage 5 lender-line pattern) — engineering.
10. `loans.brought_by_staff_id` added to 3a's loans (set at booking) so "brought by" credit (9#14 a) has a source — contract change to 3a.
11. Gratuity provision is booked only if the CA chooses it in `payroll.gratuity` (DV 9.156 is only the suggestion).
12. Perquisite tax blocks TDS approval while any taxable staff benefit exists and `payroll.perquisites` is unset — `payroll.perquisites`.
13. Payslips stay in the app (download / print) until Stage 11; urgent HR alerts by `wa.me` meanwhile — DV 9.209.
14. Absconding cannot be marked until `hr.absconding` is set; such exits are recorded as termination meanwhile — `hr.absconding`.
15. Letters and payslips in English until MMGC asks for Tamil (DV 9.213, 9.332).
16. Role lists in §6 are proposals; HR_ADMIN handles salary and identity data, so the controller should confirm adding HR_ADMIN to `MFA_REQUIRED_ROLES`.
