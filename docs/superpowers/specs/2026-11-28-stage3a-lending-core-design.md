# Stage 3a — Lending core: appraisal, gold loan, workflow, interest, ledger — Design

- **Date:** 28 Nov 2026 · **Status:** draft for DigitalVetri review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (stage 3; §4.2 Scheme/Gold/Lending/Workflow/Money; §7)
- **Primary source:** proposal PDF §6 (working order), §7.1 (gold loan), §9.1–9.2 (live value, jewels), §10.1–10.2 (interest rules), §12 (policies — engine hook only; policies in 3b), §13.1 (accounts), §20.1 (MMGC must supply scheme rules).
- **Depends on:** Stage 2 (customers, KYC, loans/loan_events tables, documents, AI provider).
- **Stage 3b (separate spec):** servicing (interest payment, top-up, part release, closing, renewal), gold purchase, non-gold EMI loans, auto-approval policies.

## 1. Decisions (28 Nov 2026)

| Topic | Decision |
|---|---|
| Business rules | **Nothing about MMGC's interest rules is assumed.** The PDF says only: interest accrues daily, to the day, with the scheme's minimum days, grace and penal rules (§10.1, §7.4); MMGC supplies the real rules (§20.1). Every rule below is a per-scheme admin setting. |
| Monthly → daily conversion | Per-scheme admin choice, **no pre-selected default** (scheme can't be saved without it): `DIV_30` (monthly ÷ 30 per day), `ANNUAL_365` (monthly × 12 ÷ 365), `CALENDAR_MONTH_THEN_DAILY` (whole calendar months at the monthly rate + remaining days at monthly ÷ days in that month). |
| Part month | Optional scheme setting `partMonthAsFull` (with threshold days), **off by default**. |
| Ledger | Core double-entry ledger built **in 3a**; every payout/payment posts. Stage 8 adds bank matching, daily close, GST, Tally. |
| Approval chain | **Configurable per request type** (MD edits, versioned, audited). Default chain: Operations raises → Appraiser checks → OH approves up to `approval.limits.ohMaxPaise`, MD above → Accounts prepares payout → second person checks → paid. Replace with MMGC's real chain when screenshots arrive. |
| Agreement | MD-editable, versioned template with placeholders; a clearly marked **DRAFT** wording until MMGC's lawyer supplies text; each loan records the template version. |
| Demo sample | "₹2,81,000 × 3% × 7 months = ₹59,010" is from the demo app's data (another project) — kept only as a sample test, not as MMGC's rule. |

## 2. Scope

### 2.1 Scheme config v2 (D7)
Versioned, parse-on-read schema (`schemaVersion: 2`), old v1 configs upgraded on read. Fields: interest basis (`MONTHLY_RATE` / `ANNUAL_RATE`), rate bps, monthly→daily conversion (required when MONTHLY_RATE), minimum days, grace days, penal rate bps + penal basis (`PRINCIPAL` / `OVERDUE_INTEREST`) + penal start rule, `partMonthAsFull` (+ threshold), interest due cycle (days or calendar month), rounding mode (`PAISA` / `RUPEE_NEAREST` / `RUPEE_UP`) and where it applies (per charge / per statement), loan-per-gram by purity, max LTV bps, tenure days, min/max amount. Scheme editor requires every money-changing choice explicitly.

### 2.2 Appraisal (PDF §7.1, §9.2)
Jewel: description, category, photos (S3), gross/stone/net mg (net computed, editable stone), purity ppt (declared + tested, test method TOUCHSTONE/XRF/ACID/OTHER, override needs reason), HUID. Appraisal summary: total net mg by purity, metal value at today's **approved** gold rate (refuse if today's rate isn't approved; show the latest approved and its date), eligible amount + LTV under **every active scheme**, best-fit recommendation with reason. Duplicate-jewel hook (photo hash only now; AI photo match is Stage 10).

### 2.3 Workflow engine
Request types (GOLD_LOAN now; 3b adds servicing types). Request: customer, type, stage, assignee role/person, data jsonb, SLA due-at per step, history (append-only). Steps from the versioned chain definition. Actions: submit, approve, return (with reason), reject, reassign. Two-person: the raiser can't approve; a step can't be approved twice by the same person where the chain says "different person". SLA: worker job every minute escalates overdue steps to person → department head → OH; My actions shows each with deadline and age. Policy hook interface (`evaluatePolicies(request) → {approve, policyVersion, evidence} | null`) — returns null until 3b.

### 2.4 Gold-loan journey (PDF §7.1)
"What does the customer want?" → Gold loan → customer (Stage 2) → appraisal → scheme choice (default = best fit; any eligible may be chosen with reason) → amount (≤ eligible) → documents checklist → submit → approval chain → **payout**: Accounts prepares (mode CASH/BANK/UPI, reference, proof upload), a different person checks (DB CHECK preparer ≠ checker), cash-limit hard block (`cash.limits`), funding check hook (Stage 7) → **booking** in one transaction: loan (sub-head from a dedicated series counter per concern+type — D8; never `updateSetting`), pins scheme version + gold-rate id(s), DISBURSAL loan event, ledger transaction, gold lot with its jewels (reference total weight + reference photos; no packet, seal or QR label), customer event, audit → PDFs.

### 2.5 Interest engine (`packages/domain`, pure, property-tested)
`accrue(loanEvents, schemeConfig, asOf) → { principal, interest, penal, breakdown[] }` where breakdown lists each period with days, rate, basis and formula text (feeds "explain every number"). Rules: simple interest on outstanding principal; daily accrual per the chosen conversion; minimum-days floor on early closure; grace before penal; penal per basis; rounding per mode; payments (3b) allocate interest → penal → principal by default (allocation order is a scheme setting); principal payments reduce the base from that date. Imported loans (OPENING_BALANCE) accrue from the as-of date using legacy terms captured at import (or a scheme version chosen by the MD in a "assign scheme to imported loans" screen). Property tests: monotonic in days, additive over splits, zero days → zero (unless minimum days), conversion equivalences (DIV_30 × 30 days = monthly), rounding never drifts the ledger.

### 2.6 Ledger core
Accounts (chart: cash per branch, each bank, each IPM account, loan principal receivable per concern+type, interest receivable, interest income, penal income, suspense…), account types, ledger transactions + entries (**append-only**, deferred constraint debits = credits per transaction, amounts bigint paise > 0, side DR/CR), reversal = new transaction referencing the original. Posting rules as code (`postDisbursal`, later `postPayment`…). Account balances derived (query), cached view rebuildable.

### 2.7 PDFs
Server-rendered (React-PDF or HTML→PDF via the worker), branded (logo, company settings), Tamil-ready fonts: loan agreement (template version + DRAFT watermark while draft), appraisal slip (jewels, weights, purity, photos thumbnails, value, LTV), payout receipt. Stored in S3, linked to the loan and the customer's Documents (category "loan agreements" / "gold").

### 2.8 Permissions
`appraisal.create`, `requests.raise`, `requests.approve.oh`, `requests.approve.md`, `payout.prepare`, `payout.check`, `loans.book` (system via payout check), `ledger.view`, `workflow.manage` (MD), `templates.manage` (MD). Matrix set in the contracts task.

## 3. Build tracks (after a 3a contracts task: schema + migration, permissions, interfaces)
- **A Interest engine + scheme config v2** (domain, editor).
- **B Appraisal** (jewels, photos, valuation, best-fit, UI).
- **C Workflow engine** (requests, chains, SLA worker, My actions, chain editor).
- **D Payout + booking + ledger** (two-person payout, cash block, series counter, booking transaction, ledger, posting rules).
- **E PDFs + templates** (agreement template editor, renderers, labels).
- **F Journey UI** (gold-loan guided journey wiring B→C→D→E, loan page).
- **G Integration** — E2E journey at 6 viewports + axe, whole-stage review.

## 4. Gate
All green in CI; interest engine property tests; hand-computed worked examples for every conversion option and each rule (minimum days, grace, penal, rounding) documented in the test file with the formula; a full gold-loan journey E2E from appraisal to booked loan with balanced ledger; two-person and cash-block tests at service + DB level. **MMGC acceptance:** once MMGC supplies scheme rules, their sample loans reproduce to the paisa.
