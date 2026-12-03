# Stage 8 — Accounts, daily close & compliance — Design

- **Date:** 3 Dec 2026 (overnight) · **Status:** draft 3 Dec 2026 (overnight) — for PO review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (§4.3 closed-day guarantee, §5 stage 8, §7.1 hard blocks)
- **Execution plan:** `.superpowers/sdd/stage8/s8-plan.md`
- **Depends on:** Stage 3a (ledger `post` / `reverse`, payouts two-person, workflow, templates and PDFs), Stage 3b (payments, receipts, fee charges, credits, `document_jobs`, `ledger.interestRecognition`), Stage 4 (gold lots per locker, transit, custody consistency). Reads Stages 5–7 (money at risk, field cash, IPM accounts, investor TDS) only through registries; each of those stages registers its own close check or TDS source when it merges (§3.1).

## 0. Sources and precedence

1. **The proposal PDF** (`.superpowers/sdd/proposal.txt`) — §13.1 (accounts), §13.2 (daily close), §13.3 (compliance), §8.3 (audit pack), §8.4 (complaints, referral partners, deceased borrower), §3 ("Automatic, reviewed"; "Releasing money … always with a second person checking"), §16.2 ("Daily reconciliation and close: 2–3 hours → 20–30 minutes"), §17 (immutable records, two-person control, daily proof, export at any time, regulation note), §19.1 ("A parallel run"), §20.1 ("Recovery procedure, cash rules, GST and TDS (with MMGC's advisors)"). It wins over everything except product-owner decisions.
2. **Product-owner decisions:** `docs/decisions-2026-11-28-later-stages.md` (28 Nov: accounting export — build Tally Prime XML + a generic Excel export; the CA confirms the format), the 2–3 Dec decisions in `.superpowers/sdd/overnight-2026-12-03.md` §3 (one company; cash, UPI and bank transfer only — no cheques, no DD; one MD changes settings alone, live at once; one MD is the Owner; **no Account Aggregator — Accounts imports and checks bank statements**; Tamil / English papers per customer, wording by DigitalVetri, MD approves; AI only suggests), `docs/client-questions/source/v7/po-answers.json` (v6 stage8 item 1: one cash box or a till per counter person, the MD chooses per branch; item 2: cash / UPI / bank transfer, no cheques, no DD; item 4: one company; item 6: income timing — as earned or when paid, incl. penal — a setting the CA picks; item 11: e-invoice on/off, input-credit %, reverse-charge list — the CA sets them; stage8 "3": no Account Aggregator; "22": wording by the IT team, the MD checks with the lawyer; "17": opening process is MMGC's / the CA's at go-live).
3. **Settings build list** (`docs/client-questions/source/v4/settings-list.json`, stage8 items, cited "settings 8#n", plus 10#6 and 10#7 which are payment rules): each is a **REQUIRED** MD setting with **no default**; every listed option is built except options the PO removed (cheques, DD, per-company splits).
4. **DigitalVetri internal defaults** (`docs/client-questions/source/v3/defaults/stage8.json`, cited "DV 8.xxx"): seeded and editable, labelled "DigitalVetri default — change in Settings". A DV value that moves money or lets money out is not seeded: it becomes REQUIRED with the DV value shown as the suggested option. DVs written per concern (8.006, 8.008, 8.010, 8.017, 8.116, 8.118, 8.237) are read for **one company** with a concern column for reports.
5. Anything in none of these: an MMGC money / business rule is a **REQUIRED** setting (listed in §15); an engineering choice takes the safest, simplest option (also listed in §15).

Every setting in §7 is labelled **REQUIRED** or **DV default (id)**.

## 1. Decisions

| Topic | Decision | Source |
|---|---|---|
| Ledger | The 3a double-entry ledger stays the one ledger. Stage 8 adds account and transaction kinds, the closed-day guard, manual journals, expenses and registers. Corrections are new entries (reversal with a reason), never edits. | PDF §13.1, §17; parent §4.3 |
| Bank statements | **Imported by Accounts** from the bank's own download (Excel / CSV), never fetched automatically (no Account Aggregator). Exact matches (same amount and same UTR / reference) match automatically; every other match is confirmed by a person; only unmatched lines need attention. | PO 3 Dec; PDF §13.1 "Only unmatched lines need attention"; DV 8.126, 8.127 |
| Bank statement format | Excel / CSV only, with a saved column mapping per bank account (Stage 2 importer pattern, AI may suggest the mapping, a person saves it). PDF statements are not read: money lines are never AI-read in bulk. | Engineering (safest); PO Excel only |
| Daily close | Per branch, then the company (DV 8.194). The PDF's checks: cash in hand (blind denomination count), each bank and IPM account (statement), gold lots in each locker (physical count — lots, not packets, decision 28 Nov), lots in transit (zero or explained), payments awaiting check (zero or explained); the sixth: money at risk explained (DV 8.180). Signed by the Accounts Head then the OH (DV 8.206); a closed day is locked; any change needs MD approval and is recorded. | PDF §13.2; DV 8.180–8.206 |
| Closed-day guard | A DB trigger refuses any ledger posting, payment or payout dated within a locked day unless an MD-approved reopen covers that exact entry (named entries only, DV 8.211). | Parent §4.3, §7.1; PDF §13.2 |
| Two-person payments | Kept from 3a (preparer ≠ checker, DB CHECK). Stage 8 adds checker thresholds (Accounts Head / MD above set amounts), a fallback checker, net-banking maker / authoriser recording, proof rules and returned transfers. | PDF §13.1, §17; settings 8#1, 8#2; DV 8.089–8.102 |
| Payment proof reading | A UPI screenshot or bank advice is read by the Stage 2 AI provider (amount, reference, date); the person entering confirms each field; the bank match is the second check. Fraud signals (reused or edited proofs) arrive with Stage 10. | PDF §13.1, §15; DV 8.110–8.112; PO "AI only suggests" |
| Cash limits | The existing `cash.limits` hard block stays (PDF §13.3 example values, no override). How the limit is counted, cash to other lenders / for purchases / for expenses, and PAN / Form 60 needs are REQUIRED settings the CA sets (settings 8#13, 8#14, S8-Q8). A limit change needs the CA's written confirmation attached (DV 8.231). | PDF §13.3; parent §7.1 |
| Income timing | Uses 3b's REQUIRED `ledger.interestRecognition`, widened to cover penal and charges (as earned / when paid) — the CA picks. | PO v6 stage8 item 6 |
| GST | GST invoices for processing fees and other taxable charges (PDF §13.3); rates, exemptions, invoice timing, place of supply, e-invoice, input-credit share and reverse-charge list are REQUIRED settings the CA sets. No invoice is issued while unset; the charge itself is still recorded and the invoice is issued when the setting is saved (an item lists them). | PDF §13.3; settings 8#10; S8-Q5; PO v6 stage8 item 11 |
| TDS | Stage 8 owns the **TDS register, returns data and certificates** for every source: vendors (Stage 8), investor interest and IPM fees (Stage 7), salaries (Stage 9 → 24Q). Each source registers a reader; returns are prepared for the CA to file (PO v6 stage9 item 7: the software makes the files, the CA uploads, Accounts pays with a second-person check). | PDF §13.3; decision 28 Nov (investor TDS); settings 8#30 |
| Accounting export | Tally Prime XML **and** a generic Excel journal export, daily after the close is signed (DV 8.335). The CA confirms the format; the mapping of each MMGC-360 account to a Tally ledger is entered by Accounts with the CA. | Decision 28 Nov; PDF §13.1; S8-Q14 |
| One company | One set of books for MMGC. AP, GRC, MAX are a **concern** column on postings for reports and profit per concern (PDF §13.1 "so profit per concern is complete"); no inter-concern balances or transfers. Shared costs are split between concerns only in reports, per REQUIRED `accounts.concernCostSplit`. | PO 2 Dec; settings 8#22 |
| Cash places | Per branch the MD chooses one cash box or a till per counter person (each a CASH ledger account); petty cash is a separate box counted in the close (DV 8.161). | PO v6 stage8 item 1; settings 8#12 |
| Payment modes | Receipts and payouts: cash, UPI, bank transfer. No cheques, no DD; cheque-only options in the settings list and DVs are dropped; "cheque bounce" charges are not built. | PO 2 Dec |
| External logins | The statutory auditor and the CA get **time-limited, read-only** access (DV 8.329, 8.351) through staff accounts flagged external with a fixed read-only permission set and an expiry — no new role (the PDF's 14 roles stay). | Engineering; PDF §17 "Who can see what" |
| Regulated rules | Licence rules (pawnbroker / money-lending), FIU, CKYC, sanctions checks are built only as far as MMGC's advisors set them (PDF §17): REQUIRED `compliance.applicable` and `compliance.licenceRules`; nothing is assumed. | PDF §13.3, §17; S8-Q7, S8-Q8 |

## 2. Scope (PDF section by section)

### 2.1 Double-entry ledger and chart of accounts (PDF §13.1, §17)
"Every rupee that moves — cash, company bank, IPM accounts — is recorded in a balanced, permanent ledger. Corrections are new entries, never edits."
- The 3a ledger (append-only, balanced per transaction, deferred check) is reused. Stage 8 adds the account kinds and transaction kinds of §3.2 and the **concern** and **branch** dimensions on every posting line (branch split as Tally cost centres, DV 8.013, 8.337).
- **Chart of accounts screen:** groups (Assets, Liabilities, Equity, Income, Expenses) and kinds; Accounts Head adds / renames an account with an MD's approval (DV 8.014); an account with entries can be closed only at zero balance, Accounts Head proposes, an MD approves (DV 8.015).
- **Manual journal entries:** raised per REQUIRED `accounts.adjustmentApprovals` (settings 8#3: Accounts Head only or any Accounts staff), always with a reason and a supporting document (DV 8.140), dated the original date if that day is open, else today (DV 8.142). **Blocked** on control accounts that change only through their own screens: loans, interest and penal receivable, customer credits, gold stock, investor deposits, pledge loans, TDS / GST payable (DV 8.139).
- **Suspense:** one suspense account for the company (DV 8.017 read as one company); every suspense entry cleared within 7 days, then Accounts Head, OH 3 days later (DV 8.018).
- **Rounding** differences go to the existing ROUNDING account (DV 8.173). **Takeover advance** is Stage 5's TAKEOVER_RECEIVABLE (DV 8.178 — no change).
- **MDs' own money** (capital, drawings or directors' loan accounts, expenses MDs pay, where yearly profit goes): REQUIRED `accounts.ownersAccounts` (S8-Q3). No MD account is posted to until set.
- **Scope of the books:** REQUIRED `accounts.scope` (S8-Q1): (a) full accounts in MMGC-360, or (b) daily money here, the CA's fixed assets / depreciation / year-end entries in Tally. Option (b) is the PDF's model and is fully built. Option (a) would add a fixed-asset register and depreciation run (≈ 10 h, one table) — listed in §14 and not built until chosen.

### 2.2 Two-person payments, payouts desk and proofs (PDF §13.1 "Two-person rule", §3, §17)
"Every payment is prepared by one Accounts Executive and checked by another; the system never lets the same person do both."
- Reuses 3a `preparePayout` / `checkPayout` for every money-out purpose. Stage 8 adds purposes VENDOR_PAYMENT, EXPENSE, PETTY_CASH_TOPUP, INTERNAL_TRANSFER, REFERRAL_COMMISSION, TAX_PAYMENT, UNIDENTIFIED_RETURN and beneficiary types VENDOR, REFERRAL_PARTNER, GOVERNMENT, MMGC_ACCOUNT.
- **Checker thresholds** (REQUIRED `payments.checkerThresholds`, settings 8#1): the Accounts Head must be the checker above ₹X; an MD must also confirm above ₹Y; branch cash payouts per day — no limit, or an MD confirms each one above ₹Z.
- **Only one Accounts person at work** (REQUIRED `accounts.fallbackChecker`, settings 8#2): checker = Accounts Head on the app / OH / an MD / nobody (the payment waits); MDs approve only or may also check.
- **Net-banking** (DV 8.089, 8.090): for a bank transfer, the checker records the bank's maker and authoriser; the person who checks in MMGC-360 is never the one who authorises in net-banking (service check on the recorded names).
- **Proof** (DV 8.095): UTR + screenshot for bank / UPI; a signed voucher photo for cash. For a cash payout the checker counts the cash in front of the payee (DV 8.096, confirmed on screen).
- **Ageing** (DV 8.097): a prepared payment not checked within 1 hour → Accounts Head; OH after 2 hours.
- **Rejected by the checker:** corrected and resent, both versions kept (DV 8.099). **Cancel a checked payment that has not left:** Accounts Head with a reason (DV 8.100). **Returned transfer** (wrong / closed account): reversed when the return appears on the statement, Accounts Head alerted; a new payment needs fresh two-person checks (DV 8.101). **Same payee, same amount twice in a day:** warning, continue with a reason (DV 8.102).
- **Paying account:** Accounts may pick another MMGC bank account with a reason (DV 8.073, one company).
- **Third-party accounts:** REQUIRED `payouts.accountRule` (settings 8#8 + 10#7): only the customer's own account (sole / first holder) — today's 3a rule; also joint accounts where the customer is any holder; also a family member's account with Compliance / MD approval and a signed letter. **While unset the 3a rule holds** (own account only); choosing b or c widens the 3a DB guard (contracts) and adds the approval step.

### 2.3 Receipts, direct-to-bank money and payment-proof reading (PDF §13.1 "Payment proof reading", §3)
"A UPI screenshot or bank advice is read automatically — amount, reference and date fill themselves."
- Counter receipts stay 3b's. Stage 8 adds: proof photo → Stage 2 AI provider (`DOCUMENT_EXTRACT`, new schema PAYMENT_PROOF: amount, reference / UTR, date, payer name, payee VPA / account last 4, status) → the person entering confirms; **amount and reference are retyped**, not ticked (DV 8.110–8.112 with Stage 10's confirm rule). If the amount read differs from the amount entered: blocked until they match or the Accounts Head allows it with a reason (DV 8.112). Every UPI / bank receipt carries its UTR (DV 8.111, DB CHECK).
- **Money a customer pays straight into MMGC's bank:** posted by Accounts from the statement line; a second Accounts person confirms the loan (DV 8.109). A payer other than the borrower is recorded with name and relationship (DV 8.114).
- **Value dates** (REQUIRED `payments.valueDates`, settings 8#15 minus cheque options): for UPI / bank transfer, interest stops on the date money reaches MMGC's bank or the date the customer sent it; payout counts when handed over. Modes customers may pay by and MMGC may pay out by: ticks from cash / UPI / bank transfer only.
- **Screenshot credit** (REQUIRED `payments.screenshotCredit`, settings 10#6 + 8#15): (a) no credit until the bank shows it, or (b) credit after a person checks it, the money must reach the bank within N working days or the credit is reversed. Pending, failed, reused or paid-to-someone-else screenshots are always refused.
- **Closed days / Sundays** (REQUIRED `payments.closedDays`, settings 8#19): allowed and dated the next working day / allowed and dated the actual day / not allowed. Entries after the close starts are dated the next business day (DV 8.190).
- **Receipt numbers:** one company series per branch and financial year, restarting each 1 April with the year in the number, e.g. `CBE/R/26-27/00001` (DV 8.118, 8.061 read as one company; concern printed on the receipt). One receipt per payment (DV 8.116 "one per concern" dropped — one company).
- **Receipt cancellation:** Accounts Head the same day; later only by a reversal approved by the OH (DV 8.119).
- **Unidentified money** (REQUIRED `unidentifiedMoney`, settings 8#16): money with no customer named is held, returned to the sender after N days approved by OH / MD; uncollected customer credits reported after N months, then kept owed or moved to "unclaimed" after N years (CA).

### 2.4 Automatic bank reconciliation (PDF §13.1, §13.2; PO no Account Aggregator)
"Bank statements are imported … and matched to recorded payments. Only unmatched lines need attention."
- **Import** every working day before the close (DV 8.123), by an Accounts Executive (DV 8.125): the bank's Excel / CSV; column mapping saved per account; duplicate lines refused (line hash per account); **an import whose opening balance ≠ the previous closing balance is refused** until the missing statement is added (DV 8.132). IPM member accounts (ledger kind IPM, Stage 7) are imported the same way.
- **Matching:** automatic only for same amount + same UTR / reference (DV 8.126); amount matches with a slightly different reference or date are **proposed** and confirmed by a person (DV 8.127), a second Accounts person for near matches (DV 8.125); one line ↔ several entries (and the reverse) when the totals are equal, confirmed by a person (DV 8.128). A line is never matched twice; a matched pair can be unmatched only with a reason (audited).
- **Unmatched bank lines:** Accounts Head, escalated to the OH after 2 working days (DV 8.129). **Recorded entries not in the bank** within 2 working days: Accounts Head + OH (DV 8.130).
- **Bank charges and interest credited** appear only on the statement: posted from the line, confirmed by one Accounts person (DV 8.131). Overdraft interest is recorded when the bank debits it (DV 8.069).
- **Bank errors:** kept open with the bank's complaint number, carried forward until reversed (DV 8.133).
- **Monthly bank reconciliation statement** per account, signed by the Accounts Head by the 5th (DV 8.134).
- **Cash deposited at the bank** is "cash in transit" until the statement shows the credit (DV 8.078); branch-to-branch cash: the receiver counts and confirms, a difference alerts the OH (DV 8.080); unconfirmed after 4 hours (branch) / the next working day (bank) → OH (DV 8.081).

### 2.5 Adjustments and internal transfers (PDF §13.1)
"Recorded with two-person approval; amounts above a set limit also need the OH."
- Internal transfers (cash → bank, bank → cash, bank → bank, between branches, IPM accounts, petty cash top-up — DV 8.135; no inter-concern kind, one company): prepared by one Accounts person, checked by another; amount bands per REQUIRED `accounts.adjustmentApprovals` (settings 8#3: Accounts Head up to ₹X, OH up to ₹Y, an MD above). Money moves through 3a payouts where cash or bank leaves an account.
- Adjustments and corrections to past entries: same setting and bands; a reason and a document always (DV 8.140); corrections are reversals plus new entries.

### 2.6 Bank interest accrual (PDF §13.1)
"Interest MMGC owes on each bank pledge accrues daily, so the true cost of funds is always known." — **built in Stage 7** (`pledge-accrual`). Stage 8 adds only the month-end checklist item (DV 8.217) and reports.

### 2.7 Expenses, vendors and petty cash (PDF §13.1)
"Office expenses, vendor payments and petty cash with approvals, so profit per concern is complete."
- **Vendors:** name, PAN, GSTIN, TDS section, bank account (vault, last 4 shown, two-person verified); a new vendor or a bank change approved per REQUIRED `expenses.approvals` (settings 8#4: an MD / OH / Accounts Head); first payout to a new account only after the cancelled-cheque or passbook proof is checked (DV 8.092 — proof document, no cheque payments).
- **Bills and expenses:** photo of the bill always (DV 8.147); the same vendor + bill number + amount refused twice (DV 8.148, DB UNIQUE); expense head, branch, concern; approval bands per `expenses.approvals` (Accounts Head up to ₹X, OH up to ₹Y, an MD above); TDS per `tds.payments`; GST input per `gst.setup`. Paid through a two-person payout.
- **Recurring expenses** (rent, internet, security agency) prepared on the 1st of each month for approval (DV 8.153). **Vendor advances** tracked per vendor until a bill adjusts them; Accounts Head alerted after 30 days (DV 8.156). No budgets at go-live (DV 8.158).
- **Petty cash** (REQUIRED `pettyCash.branches`, settings 8#5): fixed float per branch, single spend without approval up to ₹X, holder, top-up approved by Accounts Head / OH. Separate box, counted daily in the close (DV 8.161).
- **Shared costs** (rent, power, common staff): split between concerns **in reports only** per REQUIRED `accounts.concernCostSplit` (settings 8#22: by loan-book share at month end / fixed % / all in one concern); the month-end split is prepared automatically and confirmed by the Accounts Head (DV 8.150).
- **Cash expense limit** to one person per day (settings 8#14 option: blocked or warning) is part of REQUIRED `cash.otherLimits`.

### 2.8 Referral partner commission (PDF §8.4 "Referral partners (jewellers and agents) with commission tracking")
- Partners exist since Stage 2. Commission per REQUIRED `referral.commission` (settings 8#17: ₹ per loan / % of loan / % of interest collected / per partner; earned on payout or after N months; taken back if the loan closes or goes overdue within N days; approved by OH / MD). Stage 5's `takeover.referralCommission` figures are read for takeovers.
- Accrued nightly, listed monthly for approval, paid as a vendor payment with TDS (DV 9.257: through Accounts as vendor payments).

### 2.9 Accounting export (PDF §13.1 "journal entries in the format MMGC's accountant uses (for example, Tally)"; decision 28 Nov)
- **Tally Prime XML** vouchers and a **generic Excel** journal, produced daily after the close is signed (DV 8.335); Accounts Head runs it, the CA's office imports it (DV 8.336). Narration: loan number and customer name (DV 8.050); voucher numbers equal MMGC-360's receipt / payment / invoice numbers (DV 8.051); branch as Tally cost centre (DV 8.337); GST invoices as sales vouchers with full GST details if the CA files GST from Tally (DV 8.338, a switch in `tally.export`).
- **Mapping:** each MMGC-360 account → Tally ledger name and group, entered by Accounts with the CA (S8-Q14); an unmapped account stops the export with a plain message.
- **Reopened and changed day:** only the new correcting entries are exported; nothing in Tally is altered (DV 8.339). **Tally rejects part of an import:** the Accounts Head fixes the mapping and re-sends only the failed vouchers; the day stays "export pending" (DV 8.340).
- "MMGC can export its data at any time" (PDF §17): every register in §11 downloads as Excel (audited).

### 2.10 Daily close (PDF §13.2, §17 "Daily proof")
"At the end of every day the system prepares the close and shows only what does not match … The Accounts Head and the OH sign the close. A closed day is locked; any change to it needs MD approval and is recorded."
- **Prepared** at 18:00 (DV 8.189) per branch: each check computes the system figure and shows only differences.
- **Checks (registry `registerCloseCheck`):**
  1. **Cash in hand** per cash box / till / petty box: system figure from the ledger vs a **blind denomination count** (the figure shows only after the count is saved, DV 8.198) — notes ₹500, 200, 100, 50, 20, 10 and coins ₹20, 10, 5, 2, 1 (DV 8.199); counted by Accounts, witnessed by a second person, each on their own phone (DV 8.197, 8.200; counter ≠ witness, DB).
  2. **Each bank and IPM account:** ledger vs the imported statement's closing balance for that date; if the statement is not available until tomorrow the check may be marked "pending statement", confirmed by the Accounts Head by 11:00 the next working day (DV 8.193).
  3. **Gold lots in each locker:** Stage 4 custody count vs the physical count (count of lots, DV 8.182), counted and confirmed per REQUIRED `dayClose.deputies` (settings 8#7: Locker staff count, OH confirms — suggested).
  4. **Lots in transit:** must be zero or explained (Stage 4).
  5. **Payments awaiting check:** must be zero or explained; they may stay open if explained and move to the next day (DV 8.185).
  6. **Money at risk** (open takeover money) explained — registered by Stage 5 (DV 8.180).
  - Also (DV): the loan book from loan records = the loans-given accounts in the ledger, any difference **blocks** the close (DV 8.181); field cash not handed in — zero or explained (DV 8.184, registered by Stage 6); cash in transit (§2.4); suspense entries over 7 days (DV 8.018); gateway settlements matched (registered by Stage 11).
- **Explanations** (DV 8.187): a note and an expected clearing date; the item reappears daily until cleared; OH alerted after 2 days. **A difference that is neither zero nor explained can never be signed** (DV 8.188).
- **Cash short or in excess:** REQUIRED `cash.differences` (settings 8#11): recovered from the staff responsible with OH approval / written off with MD approval / OH decides each case; amount accepted without approval (₹0 suggested); fake note found later; excess held N days while traced, then income with OH approval. Repeated shortages linked to one person (2 in 30 days) → OH + HR (DV 8.204).
- **Signatures:** Accounts Head first, then the OH (DV 8.206), two different people (DB); deputies when one is away per `dayClose.deputies`; who accepts unfinished items (gold in transit, unchecked payments) per the same setting. Then the **company close** once every branch is signed (DV 8.194).
- **Report** to both MDs in the app (WhatsApp from Stage 11) (DV 8.207).
- **Deadline:** not signed by 21:00 → OH and MDs; the next day works normally (DV 8.191). Not closed after 2 days → **new payouts are blocked** for that branch until it is closed (DV 8.192 — a stricter control, kept). Days missed are closed the next day in date order (DV 8.196). Days with no activity (Sundays, holidays) close automatically; any activity needs a normal close (DV 8.195).
- **Lock:** a signed day is LOCKED. The closed-day trigger (§3) refuses postings, payments and payouts dated within it.

### 2.11 Reopen, month close and year close (PDF §13.2 "any change to it needs MD approval and is recorded"; §17)
- **Reopen a day:** asked by the Accounts Head or OH with a reason and the entries to be made (DV 8.210); approved per REQUIRED `periodClose.roles` (settings 8#6: any one MD / both MDs); only the named entries may be posted (DV 8.211); the day relocks by itself after 4 hours (DV 8.212); the reopened day is signed again, later days re-checked automatically and re-signed only if their figures change (DV 8.213); any day in the current financial year (DV 8.214); the other MD, OH and Accounts Head told, and the CA if the month has been filed (DV 8.215).
- **Month close** by the 10th after the CA's review (DV 8.216); before closing (DV 8.217): every day closed, bank reconciliations signed, suspense cleared, month-end interest / funding cost / shared-cost entries posted, GST and TDS figures prepared, Tally export done. Who closes and reopens months and years, and whether back-dating into an earlier month needs an MD: `periodClose.roles`.
- **Year close** and the auditor's adjustments: entered in MMGC-360 dated 31 March through an approved year reopen (DV 8.063). Year-end confirmations the system helps collect: bank, all gold lots, investor balances, institution balances (DV 8.066).
- Accounting entries other than customer payments may be dated only within open days; older dates need the OH (DV 8.219).

### 2.12 Compliance built in (PDF §13.3)

**Cash transaction limits** — "The system blocks transactions that break these limits, with no override. The exact rules are set with MMGC's chartered accountant."
- The existing hard block (`cash.limits`, receipts ≥ ₹2,00,000; loans / repayments ≥ ₹20,000 — the PDF's own examples) stays, no override; a change needs the CA's written confirmation attached and is made by an MD (DV 8.231).
- REQUIRED `cash.limitCounting` (settings 8#13): limit counts principal only / principal + interest; part cash and rest by UPI / bank if cash stays under the limit; field cash counts toward the limit; per payment or per person per day (3a open question). REQUIRED `cash.otherLimits` (settings 8#14): cash to another lender in a takeover (never / up to ₹X), cash for gold purchase (no cash / up to ₹X per person per day), cash expenses above ₹10,000 to one person a day (blocked / warning).
- REQUIRED `compliance.applicable` (S8-Q8): PAN or Form 60 above ₹X cash; yearly cash report to Income Tax; FIU-India reports; CKYC upload; sanctions / PEP checks. Each ticked item adds its checklist, register or report (see §14); none is assumed.

**Unusual patterns** — "flags for unusual patterns such as repeated cash just under limits".
- Rule-based flags (not AI) raised nightly to Compliance: 2 or more cash amounts within 10 % of a limit in 7 days (DV 8.227); 3 loans within 30 days (DV 8.283); 3 different payers within 30 days (DV 8.284); a top-up followed by closure within 15 days (DV 8.285). Compliance reviews within 3 working days and records a decision with a reason (DV 8.286; the decision list is DV `compliance.flagDecisions`); flags are seen by Compliance and MDs only (DV 8.350). A block Compliance places is lifted by Compliance with an MD's approval (DV 8.287).

**GST on fees and charges** — "Correct GST invoices for processing fees and other taxable charges."
- **Charges master** (REQUIRED `charges.master`, settings 8#10): each charge (processing, appraisal, documentation, duplicate receipt, statement copy, others) with ₹ or %, when charged, GST yes / no. 3a/3b fee charges read it.
- **GST rules** (REQUIRED `gst.customerCharges`, S8-Q5): interest / penal / minimum-days / late charges exempt or ₹%; fees with GST on top or included; invoice when charged or when paid; outside Tamil Nadu IGST or CGST + SGST; exempt interest — receipt enough or a bill of supply; rounding to the paisa or to the rupee per invoice. REQUIRED `gst.setup` (PO v6 stage8 item 11): GSTIN (from `company`), e-invoice on / off, input-credit %, reverse-charge list. REQUIRED `gst.goldSale` and `stock.valuation` (S8-Q4): GST % and value base on gold MMGC sells, TCS / TDS on bulk sale or purchase, stock at lower of cost and market or at cost.
- **Invoice** numbered in one company series per financial year (DV 8.237 as one company, e.g. `INV/26-27/00001`; concern printed); customer GSTIN optional on the customer record and printed (DV 8.247); delivered at the counter and on WhatsApp (DV 8.239; `wa.me` until Stage 11). Same-day cancel by the Accounts Head (number kept, marked cancelled); later corrections only by credit note approved by the Accounts Head (DV 8.241, 8.242).
- **Monthly GST data** for the CA: GSTR-1 data in the portal's Excel layout and a GSTR-3B summary (DV 8.248).

**TDS** — "TDS deducted at the configured rate, with certificates generated."
- REQUIRED `tds.payments` (settings 8#30, S8-Q6): rates per payment type (rent, professional / legal, contractors, referral commission, IPM member payments, interest to institutions); business borrowers deducting TDS from interest — accepted with a certificate within N days / not accepted; payee without PAN — higher legal rate / hold the payment. Statutory yearly and single-bill thresholds per section are part of the setting (entered with the CA; DV 8.255 says apply them).
- TDS on vendors deducted at payment, rounded to the rupee (DV 8.257); a lower-TDS certificate entered by Accounts with the certificate attached and a second person checking (DV 8.258).
- **TDS register** across sources (`registerTdsSource`): vendors and referral commission (Stage 8), investor interest and IPM fees (Stage 7), salaries (Stage 9). Quarterly **26Q** (and **24Q** from Stage 9's rows) data in the government utility's import format (DV 8.260); challan payments as two-person TAX_PAYMENT payouts. Certificates: an investor- / vendor-wise TDS statement, with the TRACES Form 16A uploaded and sent from the system (DV 8.262, 8.263).
- TDS deducted by business borrowers on interest they pay (S8-Q6 a): recorded as TDS receivable against their certificate.
- **Compliance calendar** (REQUIRED `compliance.calendar`, settings 8#31): who files GST and TDS returns and pays (the CA files, the Accounts Head pays — suggested), reminder days.

**KYC** — "Verified documents, periodic re-KYC reminders, and flags for unusual patterns."
- **Risk level** per customer (high / medium / low) set per REQUIRED `kyc.riskRule` (S8-Q11: MMGC's rules / Compliance decides / both); Compliance may change it with a reason (DV 8.270).
- **Re-KYC** per REQUIRED `kyc.refresh` (settings 8#37): every N years for all, or by risk level; overdue action: remind only / accept payments and closure, no new loans / block all except closure. Reminders 30 days before (DV 8.272); the customer gives a signed self-declaration and a fresh photo if nothing changed, new proof if the address changed (DV 8.274); counter collects, Compliance verifies (DV 8.275); imported customers due at their next visit and within 12 months at the latest (DV 8.276); expired ID documents alert 30 days before and count as incomplete KYC (DV 8.277, reusing Stage 2's expiry job); investors on the same cycle (DV 8.278).

**Customer complaints** — "Every complaint logged with an owner, a deadline and a resolution."
- Stage 2's register is extended: channel (walk-in, phone, WhatsApp, email, letter, website form — DV 8.288), DV categories (wrong interest or charges; delay in gold return; gold damage / mismatch; staff behaviour; receipt not received; other — DV 8.289, mapped onto Stage 2's enum by adding values), any staff member logs it (DV 8.290), non-customers too (DV 8.291 — complainant name and phone when there is no customer), default owner the head of the department concerned with the usual escalation (DV 8.295), a complaint about a staff member goes to the OH (DV 8.296), complaint number and messages at each step (DV 8.298, `wa.me` until Stage 11), the owner closes with the customer's confirmation recorded, the OH sees closures weekly (DV 8.299), reopen within 30 days goes to the OH (DV 8.300), MDs' report daily for gold complaints, weekly for the rest (DV 8.302).
- **Deadlines** REQUIRED `complaints.sla` (settings 8#38): acknowledge within N working days, resolve within N days, gold complaints within N days with an MD told at once.
- **Compensation or waiver** from a complaint: REQUIRED `complaints.compensationApprovals` (settings 8#9: OH up to ₹X, an MD above); posted through Stage 6's waiver path or a two-person payout.
- **Grievance officer** printed on receipts and invoices: REQUIRED `company.grievanceOfficer` (settings 8#39); until set, receipts and invoices print "Grievance officer: to be set" and an item stays open.

**Deceased borrower** — "A defined process for nominee or legal-heir verification, approval and release."
- **Recording a death:** any staff may record it, confirmed by the OH; a family member's word pauses reminders and collection calls at once on the OH's confirmation; the death certificate is needed before any release (DV 8.305, 8.306); certificate also checked on the government portal where possible (a recorded manual check, DV 8.307). Compliance owns the case (DV 8.308).
- **Interest and penal after death:** REQUIRED `deceased.interest` (settings 8#40): continues / stops from the date of death / continues and an MD may waive; penal none / as normal / MD decides; any credit balance to the person who receives the gold.
- **Who may close and which documents:** REQUIRED `deceased.claim` (settings 8#41, S8-Q12): nominee if recorded, else legal heirs / legal heirs only; documents (death certificate, claimant's KYC, legal-heir certificate, succession certificate above ₹X, indemnity bond, other heirs' no-objection); several heirs — all consent or one heir with an indemnity bond.
- **Release and heirs:** REQUIRED `deceased.release` (settings 8#42, S8-Q13): release approved by one MD / both MDs / OH + MD; heir may take over as a new loan (yes / no — a new loan number linked to the old, as for renewal, PO); settle within N days of complete documents; no heir — wait N months, notice, then recovery (Stage 6's recovery process).
- Gold goes back only through Stage 4 / 3b hand-back to the verified claimant (two staff, photographed). The family is contacted by phone and letter only (DV 11.170).

**Records** — "Retention rules per document type, and a one-click audit pack for any period."
- **Retention periods** per document / record type: REQUIRED `records.retention` (the lawyer's figures; Stage 2's General-sheet item). A record at the end of its period is listed for an MD to approve deletion — never deleted automatically (DV 8.322); records linked to a court case, dispute or complaint held until Legal releases them (DV 8.323); a customer's deletion request while the law still requires keeping is kept until the period ends, then deleted, customer informed (DV 8.324). Append-only tables (ledger, custody, audit) are never deleted by this process — only documents and personal fields are erased, with an audit row.
- **Audit pack** for any period (PDF §13.3; Stage 2 has the per-customer pack): one zip with signed PDF reports and Excel registers (DV 8.326): day book and ledgers, trial balance, daily close reports with signatures, bank reconciliations, cash count sheets, GST invoice register, TDS register, loan register, gold register (lots and custody), pledge register, waivers and reopens (DV 8.325). Download by MD, Accounts Head, Compliance, each recorded (DV 8.327); identity numbers masked except where the auditor needs them with an MD's approval (DV 8.328).
- **Auditor and CA logins** (DV 8.329, 8.351): read-only, time-limited (§1).

**Licence rules** — REQUIRED `compliance.licenceRules` (S8-Q7): none, or the rules MMGC sends (interest limit, ticket format, registers, reports). Built only when sent (§14).

### 2.13 Provisioning and write-off (S8-Q2, settings 8#25)
REQUIRED `accounts.provisioning`: provision X % of loans overdue over N days / none, write off when final; write-off from the provision first or straight to bad debts; money recovered later as income or reversing the write-off. Recovery losses from Stage 6 (`recovery.shortfall` write-off) post through it. Until set, no provision is posted and a write-off is refused with "The CA must set how write-offs are booked".

### 2.14 Opening balances, start date and parallel run (PDF §19.1; S8-Q9, Q10)
- REQUIRED `accounts.startDate` (S8-Q9): 1 April / start of a month / the day the Excel files stop; whether this year's income and expenses so far come from Tally.
- **Opening trial balance** import (Excel, mapped like Tally, S8-Q10 optional) or typed in; Accounts enters, the Accounts Head checks, the CA's sign-off document is attached, an MD approves. Opening open items: unmatched bank entries per account, open complaints, open deceased cases (S8-Q10). Opening cash counted by Accounts, witnessed by the OH, count sheet uploaded (DV 8.059).
- During the parallel run Tally / current books stay official until sign-off (DV 8.060).

### 2.15 Accounts figures for the MDs and statements (PDF §5.1, §13.1, §16.2)
- MDs' morning accounts figures (DV 8.344): cash and bank balances, yesterday's receipts and payments, interest collected, new loans and closures, unmatched bank items, suspense balance, close status per branch — an app item at 07:15 now, a `registerBriefFigure` source for Stage 10's morning brief.
- Monthly statements by the 7th to MDs and CA (DV 8.346): profit and loss, balance sheet (as far as `accounts.scope` allows), P&L per branch, combined view with concern columns, interest income vs last month (DV 8.345; "per concern" read as concern columns of one company; "expense vs budget" omitted — no budgets, DV 8.158).

## 3. Data model (Stage 8 contracts; provisional migrations 0037 DDL / 0038 guards / 0039 integration reserved)

### 3.1 Registries (code, contracts)
- `registerCloseCheck(kind, { label, compute(db, branchId, date) → { systemFigure, needsCount, rows, blocking } })` — Stage 8 registers CASH, BANK_IPM, LOCKER_LOTS, TRANSIT, PAYMENTS_AWAITING_CHECK, LOAN_BOOK, CASH_IN_TRANSIT, SUSPENSE_AGE; Stage 5 MONEY_AT_RISK, Stage 6 FIELD_CASH, Stage 9 SALARY_AWAITING_CHECK, Stage 11 GATEWAY_SETTLEMENT register theirs when merged (a stage merged earlier is wired by S8 integration).
- `registerTdsSource(kind, reader(db, period) → TdsRow[])` — VENDOR, REFERRAL (S8); INVESTOR_INTEREST, IPM_FEE (S7, wired at S8 integration); SALARY (S9 → 24Q).
- `issueGstInvoice(tx, source)` — called by 3a/3b fee postings, Stage 6 recovery costs (`recovery.chargeableCosts`), purchases/gold sales.
- `assertDayOpen(tx, branchId, businessDate, entryRef?)` — service check; the DB trigger repeats it.
- `registerBriefFigure(key, reader)` — accounts figures for Stage 10.

### 3.2 Ledger (enums only grow)
Account kinds: EXPENSE, VENDOR_PAYABLE, VENDOR_ADVANCE, GST_INPUT, TDS_PAYABLE (`ADD VALUE IF NOT EXISTS` — Stage 7 / 9 may add it first), TDS_RECEIVABLE, CASH_IN_TRANSIT, PROVISION, BAD_DEBT_EXPENSE, OWNERS_ACCOUNT (equity / liability per `accounts.ownersAccounts`), UNIDENTIFIED_RECEIPTS (liability), REFERRAL_COMMISSION_EXPENSE. CHECK `ledger_accounts_kind_type` widened; domain `ACCOUNT_KIND_TYPES` equal (tested). Txn kinds: EXPENSE, VENDOR_PAYMENT, INTERNAL_TRANSFER, JOURNAL, BANK_CHARGE, BANK_INTEREST, CASH_DIFFERENCE, PROVISION, WRITE_OFF, TAX_PAYMENT, GST_INVOICE, OPENING_TRIAL_BALANCE, REFERRAL_COMMISSION, CONCERN_COST_SPLIT (report-only allocation, zero-sum per account). Columns on `ledger_entries`: `concern_id`, `branch_id` (dimensions; branch required for cash, already). Postings to control accounts through JOURNAL refused (trigger, DV 8.139).

### 3.3 Tables (new or changed)

| Table | Purpose / key guards |
|---|---|
| `cash_boxes` | branch, kind BOX / TILL / PETTY, holder staff (TILL), ledger account (kind CASH, one per box), active; per branch either one BOX or TILLs per `cash.branch` (trigger) |
| `day_closes` | branch (null = company close), business date, version, status PREPARING → READY → ACCOUNTS_SIGNED → LOCKED (→ REOPENED → LOCKED), accounts signer, OH signer (≠, CHECK), deputies used, signed at; UNIQUE (branch, date, version); forward-only status (trigger) |
| `day_close_checks` | append-only per close version: check kind, system figure, counted / statement figure, difference, state OK / EXPLAINED / PENDING_STATEMENT / DIFFERENCE / BLOCKING, explanation, expected clearing date, explained by |
| `cash_counts` | close, cash box, denominations jsonb, total paise (= Σ, CHECK), counted by, witnessed by (≠, CHECK), saved before the system figure is revealed (`revealed_at > saved_at`) |
| `day_reopens` | day close, requested by, reason, named entries jsonb, request id (approval per `periodClose.roles`), opened at, relocks at, closed at |
| `period_closes` | MONTH / YEAR, period, checklist results, closed by, reopened by + reason; status forward-only except an approved reopen |
| closed-day guard | trigger on `ledger_transactions`, `payments`, `payouts`: refuse rows whose business date falls in a LOCKED day of that branch, unless an open `day_reopens` names the entry reference |
| `bank_statement_formats` | ledger account (BANK / IPM), column mapping jsonb, saved by, version |
| `bank_statement_imports` | account, period from / to, opening and closing balance, file key, file hash UNIQUE per account, imported by; opening = previous closing (trigger refuses otherwise) |
| `bank_statement_lines` | append-only: import, account, txn date, value date, description, reference, debit / credit paise, running balance, line hash UNIQUE per account |
| `bank_matches` | append-only match groups: lines ↔ ledger entries / payments / payouts; kind AUTO_EXACT / CONFIRMED; proposed by, confirmed by (≠ for near matches); Σ line amounts = Σ entry amounts (deferred CHECK); unmatch = a new UNMATCH row with a reason; a line in at most one live group (partial unique) |
| `bank_items` | unmatched line follow-up: kind UNMATCHED / BANK_ERROR / NOT_IN_BANK, bank complaint no., owner, escalated at, cleared by |
| `bank_reconciliation_statements` | account, month, figures, signed by, signed at; UNIQUE (account, month) |
| `cash_transits` | from box / branch, to bank / branch, amount, carriers (two above the threshold in `cash.branch`), status SENT → CONFIRMED / DIFFERENCE, confirmed by, ledger txn |
| `payment_proofs` | proof document, AI read (fields + confidence, via `ai_calls`), confirmed values, confirmed by, reference hash (UNIQUE: the same proof never credited twice), linked payment / receipt |
| `unidentified_receipts` | bank line, amount, status HELD → PLACED / RETURNED, placed on payment, returned by payout, approved by |
| `vendors`, `vendor_secrets` | name, PAN, GSTIN, TDS section, status; bank account in the vendor vault (Stage 2 crypto helpers, `vaultAad(vendorId, kind)`), added by ≠ verified by |
| `vendor_bills` | vendor, bill no., date, amount, GST lines, TDS, photo document, expense head, branch, concern, status, request id, payout id; UNIQUE (vendor, bill no., amount) |
| `expenses` | non-vendor expenses and petty cash spends: head, branch, concern, amount, bill photo, approved by, cash box |
| `recurring_expenses`, `vendor_advances` | template per month; advance with adjustment links |
| `internal_transfers` | kind, from / to ledger account, amount, prepared by, checked by (≠), OH approval when above the band, payout / ledger txn |
| `journal_vouchers` | reason, document, lines (Σ DR = Σ CR), request id, posted txn |
| `suspense_items` | entry, opened at, cleared by entry, escalated at |
| `referral_commissions` | partner, loan, basis, amount, earned at, clawed back at + reason, approved in run, payout id |
| `gst_invoices` | number (series per FY, UNIQUE), customer (+ GSTIN snapshot), source, lines, taxable, CGST / SGST / IGST, place of supply, status ISSUED / CANCELLED (same day only, trigger), document id |
| `gst_credit_notes` | invoice, amount, reason, approved by |
| `customers.gstin` | optional column, format CHECK |
| `tds_deductions` | Stage 8's own: payee (vendor / partner), section, base, rate, TDS, threshold state, payout; lower-certificate document + checker |
| `tds_returns` | quarter, form 26Q / 24Q, rows snapshot, file key, status PREPARED → FILED (CA's acknowledgement uploaded) |
| `tax_payments` | GST / TDS / PF … challan: amount, period, payout (two-person), challan document |
| `compliance_calendar_items` | kind, period, due date, owner, done proof |
| `compliance_flags` | kind, customer, evidence jsonb (amounts, dates — no identity numbers), status OPEN → DECIDED, decision + reason, decided by, escalated at |
| `customer_kyc_reviews` | append-only: customer, risk level, set by, reason, next re-KYC due, completed re-KYC, verified by |
| `complaints` (changed) | + channel, complainant name / phone when no customer (`customer_id` nullable with CHECK one of the two), ack due, acknowledged at, reopened at, reopen count, compensation request id; `complaint_events` append-only; category enum gains DV values |
| `deceased_cases` | customer, date of death, reported by, confirmed by (OH), certificate document + portal check, status REPORTED → CONFIRMED → DOCUMENTS_COMPLETE → APPROVED → SETTLED / TO_RECOVERY, interest rule snapshot, request id; `deceased_claimants` (name, relation, KYC documents, share, indemnity / no-objection documents) |
| `legal_holds`, `retention_queue` | record type + id, due date, hold reason, MD approval, erased at (audit row) |
| `audit_packs` | period, contents, requested by, file key, downloads (audited) |
| `external_access` | staff id, kind AUDITOR / CA, read scope, expires at, granted by (MD); expired accounts cannot sign in |
| `tally_mappings` | ledger account → Tally ledger name, group, cost-centre rule; version |
| `tally_exports` | branch / company, business date, format TALLY_XML / EXCEL, file key, voucher count, status EXPORTED / PENDING / PARTLY_FAILED, failed voucher ids |
| `opening_balances` | start date, trial balance lines, entered by, checked by (≠), CA sign-off document, approved by, posted txn |
| `provisions` | period, rule snapshot, amount, posted txn |
| payouts (changed) | purposes + beneficiary types (§2.2); `beneficiary_vendor_secret_id`; bank maker / authoriser fields; `payouts_beneficiary` CHECK widened |
| counters | `receipt.<branch>.<fy>`, `invoice.<fy>`, `creditNote.<fy>`, `journal.<fy>`, `complaint` (exists) |
| grants | no UPDATE / DELETE on append-only tables (catalogue-derived 42501 test) |

## 4. Flows

1. **A payment out:** Accounts prepares (proof, mode, paying account) → checker per `payments.checkerThresholds` (≠ preparer; Accounts Head / MD above bands; fallback per `accounts.fallbackChecker`) → net-banking maker / authoriser recorded → PAID → ledger → appears on tomorrow's statement → AUTO_EXACT match.
2. **A UPI proof at the counter:** photo → AI read → staff retypes amount and UTR → mismatch blocks → payment saved (3b) → bank line arrives → match (auto if UTR equal) → if `payments.screenshotCredit` allowed credit before the bank, a "not in bank after N days" reversal item.
3. **Bank import:** Accounts uploads → opening = previous closing → lines added → exact matches auto → near matches proposed → second person confirms → unmatched lines aged → bank charges posted from lines → month-end BRS signed.
4. **Daily close:** 18:00 prepare → blind cash count + witness → bank / IPM statement figures (or pending) → locker count → registered checks → explanations → Accounts Head signs → OH signs → LOCKED → company close → report to MDs → Tally export.
5. **Reopen:** request with named entries → MD approval → REOPENED for 4 hours → only those entries post → re-sign → later days re-checked → correcting entries exported.
6. **Expense:** bill photo (AI read optional, confirmed) → duplicate check → approval band → TDS / GST input computed → two-person payout → posting.
7. **GST invoice:** fee charged (3a/3b) → `issueGstInvoice` per `gst.customerCharges` timing → PDF → counter / `wa.me`; refund → credit note.
8. **TDS quarter:** sources read → register → 26Q / 24Q files → CA files, uploads acknowledgement → challans paid two-person → certificates sent.
9. **Re-KYC:** nightly due → reminder 30 days before → overdue action per `kyc.refresh` → counter collects → Compliance verifies.
10. **Deceased borrower:** recorded → OH confirms → reminders stop → claimants and documents → Compliance checks → release approval per `deceased.release` → settlement on the engine per `deceased.interest` → hand-back to the claimant, or heir's new loan, or recovery.
11. **Retention:** weekly scan → due list → legal holds skip → MD approves → documents erased, audit row kept.

## 5. Screens (nav section **Accounts**; Compliance items under **Compliance**)

`/accounts` (today: cash and bank position, close status per branch, items) · `/accounts/payouts` (prepare / check queue, ageing) · `/accounts/receipts` (register, proof reading, direct-to-bank posting) · `/accounts/bank` (accounts, imports, matching workbench — unmatched lines, proposals, confirm, many-to-one) · `/accounts/bank/[accountId]/brs/[month]` · `/accounts/close` (branch close: checks with differences only, blind count on the phone, explanations, sign) · `/accounts/close/[id]` · `/accounts/periods` (month / year close, reopen requests) · `/accounts/transfers` · `/accounts/journals` · `/accounts/expenses`, `/accounts/vendors`, `/accounts/vendors/[id]` · `/accounts/petty-cash` · `/accounts/suspense` · `/accounts/unidentified` · `/accounts/referral-commission` · `/accounts/gst` (invoices, credit notes, monthly data) · `/accounts/tds` (register, returns, challans, certificates) · `/accounts/calendar` · `/accounts/export` (Tally / Excel, mapping, failures) · `/accounts/opening` · `/accounts/reports` (day book, cash book, bank book, ledger, trial balance, P&L, balance sheet, registers) · `/compliance/flags` · `/compliance/kyc` (re-KYC due, risk levels) · `/compliance/complaints` (extends Stage 2's list) · `/compliance/deceased`, `/compliance/deceased/[id]` · `/compliance/retention` · `/compliance/audit-pack` · Settings sections **Accounts**, **Compliance** · approval summaries for new request types · Customer 360 slots (risk level and re-KYC due on Overview; complaints channel; deceased banner) · receipt and invoice footer (grievance officer).

The blind count and the locker count are phone-first (two people on their own phones). Every amount opens its explanation.

## 6. Permissions (role lists are proposals the controller confirms)

| Permission | Roles |
|---|---|
| `accounts.view` (positions, registers, ledgers, TB, P&L) | ACCOUNTS, OH, MD (DV 8.349); external CA / auditor read-only |
| `accounts.cashPosition.view` | ACCOUNTS, OH, MD, BANKER (DV 8.348) |
| `payout.prepare` / `payout.check` | ACCOUNTS / ACCOUNTS (≠ preparer); MD per `accounts.fallbackChecker` |
| `bank.import`, `bank.match.propose` / `bank.match.confirm` | ACCOUNTS / ACCOUNTS (≠ proposer for near matches) |
| `bank.brs.sign` | ACCOUNTS dept head |
| `close.count` / `close.witness` | ACCOUNTS / any staff ≠ counter (DV 8.197) |
| `close.lockerCount` / `close.lockerConfirm` | per `dayClose.deputies` (LOCKER / OH suggested) |
| `close.sign.accounts` / `close.sign.oh` | ACCOUNTS dept head (+ deputy) / OH (+ deputy per setting) |
| `close.reopen.request` / approve | ACCOUNTS dept head, OH / MD per `periodClose.roles` |
| `period.close` | ACCOUNTS dept head (month), per `periodClose.roles` (year) |
| `journal.raise` | per `accounts.adjustmentApprovals` (ACCOUNTS dept head only or all ACCOUNTS) |
| `transfer.prepare` | ACCOUNTS |
| `expense.raise` / `vendor.manage` | ACCOUNTS, branch staff for petty cash / ACCOUNTS (approval per `expenses.approvals`) |
| `chart.manage` | ACCOUNTS dept head (MD approves) |
| `gst.manage`, `tds.manage` | ACCOUNTS |
| `export.tally` | ACCOUNTS dept head (DV 8.336) |
| `exports.accounts` (Excel registers) | ACCOUNTS dept head, MD, external CA (DV 8.343) |
| `compliance.flags.view` / decide | COMPLIANCE, MD (DV 8.350) / COMPLIANCE |
| `kyc.riskLevel.set`, `kyc.rekyc.verify` | COMPLIANCE (DV 8.270, 8.275) |
| `complaints.log` / `complaints.view` | every staff (DV 8.290) / COMPLIANCE, OH, MD (DV 8.350) + owner |
| `deceased.record` / `deceased.confirm` / `deceased.manage` | every staff / OH / COMPLIANCE (DV 8.305, 8.308) |
| `retention.approve` | MD |
| `auditPack.download` | MD, ACCOUNTS dept head, COMPLIANCE (DV 8.327) |
| `externalAccess.grant` | MD |
| `accounts.settings`, `compliance.settings` | MD (one MD alone, PO 2 Dec) |

Two-person rules (service + DB): payout preparer ≠ checker (3a); cash counter ≠ witness; close accounts signer ≠ OH signer; near-match proposer ≠ confirmer; vendor / account added ≠ verified; transfer preparer ≠ checker; opening balance entered ≠ checked; lower-TDS certificate entered ≠ checked; reopen requester ≠ approver (workflow).

## 7. Settings

| Key | Shape | Kind | Source | While unset |
|---|---|---|---|---|
| `accounts.scope` | `FULL \| DAILY_MONEY_WITH_TALLY` | REQUIRED (CA) | S8-Q1 | balance sheet shown as "as per Tally"; item |
| `accounts.startDate` | `{ date, importYearToDate: boolean }` | REQUIRED | S8-Q9 | opening balances refused |
| `accounts.ownersAccounts` | `{ kind: CAPITAL_DRAWINGS \| DIRECTORS_LOAN \| OTHER, mdExpenses: REIMBURSED \| ADDED_TO_ACCOUNT, profitTo: RATIO \| RESERVES \| CA_ENTERS }` | REQUIRED (CA) | S8-Q3 | no posting to an MD account |
| `accounts.provisioning` | `{ provision: { bps, overdueDays } \| NONE, writeOffFrom: PROVISION_FIRST \| BAD_DEBTS, laterRecovery: INCOME \| REVERSE }` | REQUIRED (CA) | settings 8#25, S8-Q2 | no provision; write-offs refused |
| `accounts.concernCostSplit` | `{ method: LOAN_BOOK_SHARE \| FIXED_PERCENT \| ONE_CONCERN, percents?, concern? }` | REQUIRED | settings 8#22 | P&L per concern shows shared costs unsplit |
| `accounts.adjustmentApprovals` | transfers / adjustments / corrections bands (Accounts Head ≤ ₹X, OH ≤ ₹Y, MD above), `journals: HEAD_ONLY \| ANY_ACCOUNTS` | REQUIRED | settings 8#3 | transfers, adjustments, journals refused |
| `accounts.fallbackChecker` | `{ checker: ACCOUNTS_HEAD \| OH \| MD \| NOBODY, mdRole: APPROVE_ONLY \| MAY_CHECK }` | REQUIRED | settings 8#2 | payment waits for a second Accounts person |
| `payments.checkerThresholds` | `{ headChecksAbovePaise, mdAlsoAbovePaise, branchCashDaily: NO_LIMIT \| MD_EACH_ABOVE (paise) }` | REQUIRED | settings 8#1 | payouts above ₹0 need the Accounts Head as checker (fails strict); item |
| `payouts.accountRule` | `OWN_ONLY \| OWN_OR_JOINT \| FAMILY_WITH_APPROVAL` (+ approver, letter) | REQUIRED | settings 8#8, 10#7 | 3a rule (own account only) |
| `payments.valueDates` | `{ upiBank: BANK_CREDIT_DATE \| CUSTOMER_SENT_DATE, payoutCounts: HANDED_OVER, receiveModes[], payModes[] }` (cash / UPI / bank only) | REQUIRED | settings 8#15 | non-cash receipts refused with a message |
| `payments.screenshotCredit` | `NO_UNTIL_BANK \| AFTER_CHECK` + `{ workingDays }` | REQUIRED | settings 10#6, 8#15 | no credit before the bank shows it |
| `payments.closedDays` | `NEXT_WORKING_DAY \| ACTUAL_DAY \| NOT_ALLOWED` | REQUIRED | settings 8#19 | payments on a closed / holiday date refused |
| `unidentifiedMoney` | `{ returnAfterDays, approver: OH \| MD, creditsReportMonths, then: KEEP \| UNCLAIMED_AFTER_YEARS }` | REQUIRED | settings 8#16 | money held, nothing returned |
| `cash.branch` | per branch `{ keptIn: ONE_BOX \| TILL_PER_COUNTER, overnightMaxPaise, startMinPaise, twoCarryAbovePaise, carriers }` | REQUIRED | settings 8#12, PO v6 stage8 item 1 | cash boxes cannot be set up; cash receipts refused |
| `cash.differences` | short handling, accepted without approval, fake note, excess hold days | REQUIRED | settings 8#11 | close with a cash difference cannot be signed |
| `cash.limitCounting` | `{ counts: PRINCIPAL \| PRINCIPAL_INTEREST, splitAllowed, fieldCashCounts, scope: PER_PAYMENT \| PER_PERSON_PER_DAY }` | REQUIRED (CA) | settings 8#13, 3a open question | strictest reading (principal + interest, per person per day, field cash counts) — see §15 |
| `cash.otherLimits` | takeover lender cash, purchase cash, expense cash > ₹10,000 per person per day (BLOCK / WARN) | REQUIRED (CA) | settings 8#14 | cash refused for these purposes |
| `cash.limits` (existing) | receipt / loan block values | DV default (PDF §13.3 examples); change needs CA document (DV 8.231) | PDF §13.3 | — |
| `pettyCash.branches` | per branch float, single spend without approval, holder, top-up approver | REQUIRED | settings 8#5 | petty cash box cannot open |
| `expenses.approvals` | bands Accounts Head / OH / MD; new vendor / bank change approver | REQUIRED | settings 8#4 | expenses and vendor changes refused |
| `charges.master` | list of charges (₹ / %, when, GST yes / no) | REQUIRED | settings 8#10 | 3a/3b keep their scheme fees; no other charge can be added |
| `gst.customerCharges` | exemptions / rates, on top or included, invoice timing, IGST rule, bill of supply, rounding | REQUIRED (CA) | S8-Q5 | charges recorded, invoices queued, item |
| `gst.setup` | `{ eInvoice, inputCreditBps, reverseChargeHeads[] }` | REQUIRED (CA) | PO v6 stage8 item 11 | no GST input posted; invoices queued |
| `gst.goldSale`, `stock.valuation` | GST % and base, TCS/TDS, buyers / stock method | REQUIRED (CA) | S8-Q4 | gold sale invoices refused; stock shown at cost "method not set" |
| `tds.payments` | rates and sections per payment type, thresholds, borrower-TDS rule, no-PAN rule | REQUIRED (CA) | settings 8#30, S8-Q6 | vendor / commission payouts with possible TDS refused |
| `compliance.calendar` | owner, payer, reminder days per return | REQUIRED | settings 8#31 | calendar shows due dates without owner; item |
| `compliance.applicable` | ticks: PAN/Form 60 above ₹X, cash report, FIU, CKYC, sanctions/PEP, none | REQUIRED (CA / Legal) | S8-Q8 | item; nothing extra checked |
| `compliance.licenceRules` | NONE \| rules document + structured items | REQUIRED (Legal) | S8-Q7 | item |
| `kyc.riskRule` | `MMGC_RULES (criteria) \| COMPLIANCE_DECIDES \| BOTH` | REQUIRED (Legal) | S8-Q11 | every customer "risk not set"; re-KYC by `kyc.refresh` all-customers period only |
| `kyc.refresh` | years (all or by risk), overdue action | REQUIRED (Legal) | settings 8#37 | re-KYC dates not computed; item |
| `complaints.sla` | ack days, resolve days, gold complaint days | REQUIRED (Legal) | settings 8#38 | Stage 2 due date typed by staff stays |
| `complaints.compensationApprovals` | OH ≤ ₹X, MD above | REQUIRED | settings 8#9 | compensation refused |
| `company.grievanceOfficer` | name, phone, email | REQUIRED | settings 8#39 | receipts print "to be set"; item |
| `deceased.interest` | interest rule, penal rule, credit goes to | REQUIRED | settings 8#40 | case cannot be settled; reminders stay paused |
| `deceased.claim` | who, documents, several heirs | REQUIRED (Legal) | settings 8#41, S8-Q12 | release refused |
| `deceased.release` | approver, heir takeover, settle days, no-heir wait / notice | REQUIRED (Legal) | settings 8#42, S8-Q13 | release refused |
| `dayClose.deputies` | Accounts Head deputy, OH deputy, who accepts unfinished items, locker count / confirm roles | REQUIRED | settings 8#7 | close cannot be signed by a deputy; locker check counted by LOCKER and confirmed by OH only (strict) |
| `periodClose.roles` | day reopen approver (one / both MDs), month close / reopen, year close / reopen, back-dating into an earlier month needs MD | REQUIRED | settings 8#6 | reopen requests refused |
| `referral.commission` | rate basis, earned point, clawback, approver | REQUIRED | settings 8#17 | commission recorded "rule not set", nothing payable |
| `records.retention` | period per record type | REQUIRED (Legal) | General sheet; DV 8.322 | nothing listed for deletion |
| `ledger.interestRecognition` (3b, widened) | + penal and charges: AS_EARNED \| WHEN_PAID | REQUIRED (CA) | PO v6 stage8 item 6 | as in 3b |
| `close.schedule` | prepare 18:00, sign by 21:00, pending statement by 11:00, block payouts after 2 days, auto-close empty days, catch-up order | DV default 8.189–8.196 | — | — |
| `close.checks` | loan book blocks, field cash, suspense age 7 days, explanation alert 2 days, denominations | DV default 8.181–8.187, 8.199 | — | — |
| `close.reopen` | relock 4 h, current FY, named entries only, notify | DV default 8.211–8.215 | — | — |
| `period.month` | close by the 10th, checklist | DV default 8.216, 8.217 | — | — |
| `bankRec.rules` | import daily, auto exact only, near match confirmed, many-to-one allowed, unmatched escalation 2 days, not-in-bank 2 days, BRS by 5th | DV default 8.123–8.134 | — | — |
| `payments.desk` | unchecked alert 1 h / 2 h, proofs, duplicate warn, cancel rules, returned transfer | DV default 8.095–8.102 | — | — |
| `cashTransit.alerts` | 4 h branch, next working day bank | DV default 8.081 | — | — |
| `suspense.rules` | 7 days, +3 days OH | DV default 8.018 | — | — |
| `expenses.rules` | bill photo always, duplicate block, recurring on the 1st, vendor advance 30 days, no budgets | DV default 8.147–8.158 | — | — |
| `compliance.flagRules` | thresholds and review days; decision list | DV default 8.227, 8.283–8.287 | — | — |
| `kyc.rekycProcess` | reminder 30 days, self-declaration, imported customers rule, expiry 30 days, investors | DV default 8.272–8.278 | — | — |
| `complaints.process` | channels, categories, routing, messages, closure, reopen 30 days, reports | DV default 8.288–8.302 | — | — |
| `deceased.process` | recording, pause, portal check, owner | DV default 8.305–8.308 | — | — |
| `tally.export` | daily after close, narration, numbers, cost centre, GST detail, failure handling | DV default 8.050, 8.051, 8.335–8.340 | — | — |
| `auditPack.contents` | contents, format, masking | DV default 8.325–8.328 | — | — |
| `numbering` | receipt / invoice / journal formats, FY restart | DV default 8.061, 8.118, 8.237 (one company) | — | — |
| `accounts.reports` | morning figures list, monthly statements by the 7th | DV default 8.344–8.346 | — | — |

Every REQUIRED key raises `accounts.settingsMissing` (or `compliance.settingsMissing`) per key, closed when saved. One MD saves alone; live at once; audited (PO 2 Dec).

## 8. Action items and alerts
`accounts.settingsMissing` · `compliance.settingsMissing` · `payout.toCheck` (+ 1 h / 2 h ageing) · `payout.returned` · `receipt.proofMismatch` · `receipt.notInBank` · `bank.importDue` · `bank.nearMatchToConfirm` · `bank.unmatchedLine` (2 days → OH) · `bank.entryNotInBank` · `bank.brsToSign` · `cashTransit.unconfirmed` · `close.toCount` · `close.toSign` (Accounts Head, OH) · `close.pendingStatement` · `close.difference` · `close.notSigned` (21:00 → OH, MDs) · `close.overdue` (payouts blocked) · `close.explanationAgeing` · `close.reopened` · `period.monthCloseDue` · `cash.overnightAboveLimit` (DV 8.076) · `cash.repeatedShortage` (OH + HR) · `suspense.ageing` · `unidentified.toPlace` · `expense.toApprove` · `vendor.advanceAgeing` · `recurring.toApprove` · `referral.runToApprove` · `gst.invoicesQueued` · `tds.returnDue` · `tax.paymentDue` · `compliance.calendarDue` · `compliance.flag` · `kyc.rekycDue` / `kyc.rekycOverdue` · `complaint.ackDue` / `complaint.overdue` (existing, extended) · `complaint.goldToMd` · `deceased.reported` · `deceased.documentsComplete` · `retention.toApprove` · `tally.exportFailed` · `externalAccess.expiring` · `accounts.morningFigures`.

## 9. Worker jobs (IST; cadences operational)
`day-close-prepare` 18:00 · `day-close-deadline` 21:00 · `day-close-pending-statement` 11:00 · `day-close-overdue` 09:00 · `empty-day-autoclose` 23:30 · `reopen-relock` every 15 min · `payout-unchecked-watch` every 15 min · `bank-ageing` 10:00 (unmatched lines, not-in-bank, screenshot-credit reversals) · `cash-transit-watch` hourly · `suspense-ageing` 09:30 · `recurring-expenses` 1st 06:00 · `vendor-advance-ageing` 09:45 · `referral-commission-accrue` 02:45 · `compliance-flags` 02:30 · `compliance-calendar` 07:00 · `rekyc-watch` 06:30 · `complaint-sla` 07:15 (extends `complaint-overdue`) · `deceased-watch` 08:00 · `retention-scan` Sunday 03:30 · `tally-export` on close signed + retry 22:00 · `month-close-reminder` 5th and 10th 09:00 · `accounts-morning-figures` 07:15 · `concern-cost-split` 1st 05:00 · `gst-month-data` 2nd 06:00 · `tds-quarter-data` 5th after quarter end 06:00.

## 10. Documents (wording by DigitalVetri, Tamil and English versions kept separate, the MD approves; "DRAFT wording" until approved)
GST tax invoice · credit note · bill of supply (if `gst.customerCharges` asks for it) · receipt footer lines (grievance officer) · daily close report (signed, per branch and company) · cash count sheet · bank reconciliation statement · vendor payment advice · TDS statement to vendors / investors (with uploaded Form 16A) · complaint acknowledgement and resolution letters · deceased borrower: claim form, indemnity bond, no-objection letter, release letter · re-KYC self-declaration · audit pack index · Tally XML / Excel journal (not customer documents). All through the `document_jobs` outbox.

## 11. Reports and dashboard tiles
Excel (audited, DV 8.342): day book, cash book, bank book, ledger of any account, trial balance, receipts register, payments register, GST invoice register, TDS register, expense register, interest income by loan, P&L (per branch, concern columns), balance sheet (per `accounts.scope`), bank reconciliation, close history, reopens and waivers, complaints register (category, ageing), compliance flags (decisions), re-KYC status, deceased cases. Tiles on Stage 6's `/dashboard`: cash and bank today, close status per branch, unmatched bank items, suspense balance, open complaints / gold complaints, re-KYC overdue.

## 12. Gate — "Books balance; the close reconciles to the rupee"
1. **Books balance:** every transaction balanced (deferred check); trial balance sums to zero after every journey; the loan book from loan records equals LOAN_PRINCIPAL (+ receivables) in the ledger to the paisa (DV 8.181), as a property test over random servicing sequences.
2. **Close reconciles:** worked examples (arithmetic in comments) for a branch day with cash receipts, UPI, payouts, a bank import, a transit deposit and a locker count — every check's system figure equals a hand calculation; a ₹1 difference cannot be signed unless explained; a blocking check cannot be signed at all.
3. **Closed-day guard** as the app user: postings, payments and payouts dated in a locked day refused; a reopen admits only its named entries; relock after 4 hours (fixed clock).
4. **Bank matching:** property tests — a line is never in two live groups; group sums equal; auto matches only on equal amount + reference; import refused on a balance gap.
5. **Two-person** rules of §6 refused for the same person, service and DB.
6. **GST and TDS** worked examples for every option of `gst.customerCharges` and `tds.payments` (threshold crossing, no PAN, lower certificate, rounding).
7. **Tally export:** golden-file test of Tally Prime XML for a fixed day (vouchers, narration, numbers, cost centres, GST details); only correcting entries after a reopen; a sample file imported by the CA's office during the parallel run (manual evidence).
8. Every REQUIRED key refuses / waits with its message and raises its item; I6 replay tests on every mutating action.
9. Typecheck, lint, all tests, web build, CI green; E2E journey at 6 viewports with axe (no serious / critical).

## 13. Out of scope / later stages
- Bank statements fetched automatically / Account Aggregator (PO: no). Cheques and DD (PO: no). Inter-company accounting (PO: one company).
- Fixed-asset register and depreciation unless `accounts.scope` = FULL (§14). Budgets (DV 8.158). Filing returns on government portals (the CA files; PO v6 stage9 item 7).
- AI fraud signals on payment proofs (reused / edited screenshots), cross-document checks, morning brief (Stage 10). WhatsApp Cloud API delivery of invoices, close reports, complaint messages (Stage 11; `wa.me` until then). Razorpay settlement matching (Stage 11 registers its close check). Payroll postings and 24Q rows (Stage 9). Investor TDS computation (Stage 7). Recovery sale process (Stage 6).

## 14. Depends on MMGC's answers

| Question | What may change | Built as |
|---|---|---|
| S8-Q1 full accounts or daily money + Tally | balance sheet scope; fixed assets and depreciation (≈ 10 h, one table) if FULL | `accounts.scope` |
| S8-Q2 provision, write-off, later recovery | provisioning postings | `accounts.provisioning` |
| S8-Q3 MDs' money, expenses, profit | owners' accounts | `accounts.ownersAccounts` |
| S8-Q4 gold sale GST, TCS/TDS, stock value | gold sale invoices, stock valuation | `gst.goldSale`, `stock.valuation` |
| S8-Q5 GST on customer charges | invoice rules | `gst.customerCharges` |
| S8-Q6 borrower TDS, no-PAN payee | TDS receivable, payee rule | `tds.payments` |
| S8-Q7 licence rules | extra registers / formats / interest limit | `compliance.licenceRules` (a new register may need a table — reported at the time) |
| S8-Q8 PAN/Form 60, cash report, FIU, CKYC, sanctions | extra checks and reports | `compliance.applicable` (each ticked item is a separate small build if chosen: Form 60 capture, SFT data, FIU STR/CTR data, CKYC upload file, list screening — not built until ticked) |
| S8-Q9 start date | opening date, year-to-date import | `accounts.startDate` |
| S8-Q10 trial balance and open items | opening data | opening balances screen + Excel template |
| S8-Q11 high-risk KYC | risk level rule | `kyc.riskRule` |
| S8-Q12, Q13 deceased claimants, heir takeover, no heir | release path | `deceased.claim`, `deceased.release` |
| S8-Q14 Tally details | mapping, XML variant | `tally_mappings`; XML checked against their Tally version |
| S8-Q15 samples (GSTR, 26Q, cash sheet, MIS, statements, screenshots) | import presets, report layouts, AI fixtures | test fixtures and per-bank import presets |

No answer requires a schema change except the two noted (FULL accounts; a licence register).

## 15. Decided overnight — for the PO to check
1. Bank statements come from the bank's Excel / CSV download only; PDF statements are not read — `bankRec.rules` (engineering).
2. Exact matches (amount + UTR) match automatically, everything else is confirmed by a person (PDF "only unmatched lines need attention" vs PO "Accounts checks manually") — `bankRec.rules`.
3. The PDF's sixth close check is "money at risk explained" (DV 8.180); loan book = ledger is an extra blocking check (DV 8.181) — `close.checks`.
4. A branch not closed for 2 days has its payouts blocked (DV 8.192, a stricter control kept) — `close.schedule`.
5. One company: one receipt / invoice / journal series per branch and year with the concern printed; DVs 8.006, 8.008, 8.010, 8.017, 8.116, 8.118, 8.237 rewritten — `numbering`.
6. Shared costs split between concerns only in reports — `accounts.concernCostSplit`.
7. Existing `cash.limits` (PDF example values) stay as the hard block; changing them needs the CA's document — `cash.limits`.
8. While `cash.limitCounting` is unset the strictest reading applies (principal + interest, per person per day, field cash counts) — `cash.limitCounting`.
9. While `payouts.accountRule` is unset, 3a's own-account rule stays; choosing joint / family widens the DB guard — `payouts.accountRule`.
10. While `payments.checkerThresholds` is unset every payout needs the Accounts Head as checker — `payments.checkerThresholds`.
11. GST invoices wait (queued, item open) until the CA sets the GST rules; the charge is still recorded — `gst.customerCharges`, `gst.setup`.
12. Income timing reuses 3b's `ledger.interestRecognition`, widened to penal and charges — `ledger.interestRecognition`.
13. Stage 8 owns one TDS register and the 26Q / 24Q files across Stages 7, 8 and 9 through `registerTdsSource` (engineering).
14. Auditor and CA get time-limited read-only staff accounts flagged external, not a new role (keeps 14 roles) — `external_access` (engineering).
15. Licence rules, FIU, CKYC, sanctions and PAN/Form 60 are built only when ticked — `compliance.applicable`, `compliance.licenceRules`.
16. Unusual-pattern flags are rule-based (not AI); the Compliance decision list is a DV list — `compliance.flagRules`.
17. Full accounts (fixed assets, depreciation) are not built unless S8-Q1 chooses them — `accounts.scope`.
18. Retention never deletes ledger, custody or audit rows; only documents and personal fields after an MD approves — `records.retention`.
19. Complaints from non-customers make `complaints.customer_id` nullable (Stage 2 table change, contracts) — DV 8.291.
20. Heir takeover is a new loan number linked to the old (as for renewal, PO) — `deceased.release`.
21. Cheque-bounce charges and cheque value-date options are dropped (no cheques); "cancelled cheque" survives only as a bank-proof document — `charges.master`, `payments.valueDates`.
22. Vendors get their own vault table using Stage 2's crypto helpers (customer vault is customer-scoped) — `vendor_secrets` (engineering).
23. Grievance officer unset → receipts and invoices print "to be set" rather than blocking receipts — `company.grievanceOfficer`.
24. Daily close is per branch then a company close (DV 8.194) and needs two different signers — `close.*`.
25. Opening trial balance: entered, checked by a second person, CA document attached, MD approves — `accounts.startDate`.
