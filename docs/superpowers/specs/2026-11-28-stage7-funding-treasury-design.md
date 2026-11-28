# Stage 7 — Funding, treasury & profitability — Design

- **Date:** 28 Nov 2026 · **Status:** draft — open questions in §5
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (stage 7)
- **Primary source:** proposal PDF §2.1 (IPM model: MMGC pledges customers' gold with banks, NBFCs and pawn brokers in an IPM member's name), §7.6 (pledge & release), §7.7 (investments), §11.1–11.6 (treasury view, funding check, cash forecast, investor balance view, profit per loan, more business), §17 note on regulation.
- **Decisions:** `docs/decisions-2026-11-28-later-stages.md` (staff-cost option, MD-set loss table).
- **Depends on:** Stage 3a (ledger, workflow, payouts), Stage 4 (gold lots, custody to institutions), Stage 5 (open takeover money).

## 1. Decisions (28 Nov 2026)

| Topic | Decision |
|---|---|
| Staff time in profit per loan | **Admin/MD option**: per-hour cost by role/person × real workflow step times, **or** a flat staff cost per loan type. |
| Expected loss | **MD-set loss table**: risk band × repayment record → expected-loss %. |
| Regulation | Re-pledging through individuals and taking investor money are regulated (PDF §17): the system enforces the rules MMGC's advisors set (limits, TDS, concentration), never assumes them. |

## 2. Scope

### 2.1 IPM members & institutions (PDF §2.1, §7.6)
IPM member (person in whose name gold is pledged): KYC, limits (total value, per institution, concentration %), active flag. Institutions (bank / NBFC / pawn broker + branch, rate card). Accounts per IPM member (ledger).

### 2.2 Pledges & releases (PDF §7.6)
Pledge = gold lots (Stage 4) handed to an institution in an IPM member's name: amount received, rate, due date, institution receipt (AI read + confirm), custody events to the institution, accrued interest owed (daily, per the institution's terms — admin-entered), due-date reminders. Release: payment, gold back via custody chain (weigh + photos; mismatch freeze), interest settled, ledger. Closing / part release of a customer loan whose gold is pledged raises the linked release automatically (3b hook).

### 2.3 Pledge optimiser (PDF §7.6, §11.1)
When funds are needed: recommend which lots to pledge, with which IPM member and institution, within each member's limits and concentration rules, at lowest cost. When cash is available: recommend releasing the most expensive pledge first. Recommendations only — a person decides.

### 2.4 Investors (PDF §7.7)
Investor (KYC), investment (amount, rate, tenure, payout frequency, TDS rule per advisor), recorded by **two people** (Investment vs Accounts — parent §7.1); payout schedules generated; payouts prepared for approval (two-person payout); TDS computed per the configured rule; statements (PDF + wa.me); maturities flagged in advance.

### 2.5 Treasury (PDF §11.1–11.4)
Daily treasury view (cash, each bank, each IPM account, money out in open takeovers), cost of each funding source, **idle-money alert** with a concrete recommendation and its monthly saving, **funding check at approval** (fills the 3a/5 hook: available today? source? cost? — never approve unfunded money: hard block), **30/60/90-day cash forecast** (investor payouts, pledge dues vs expected interest, closings, takeover recoveries), **investor balance view** (12 months: interest receivable vs payable, maturities both sides, gap).

### 2.6 Profit per loan (PDF §11.5) & more business (§11.6)
Contribution = interest + fees − cost of funds actually used (allocated by source) − staff cost (per the option) − expected loss (loss table); roll-ups by scheme, concern, loan size, staff, month. Top-up alerts, renewal offers, **win-back messages only to opted-in customers**, takeover intelligence (Stage 5), **scheme simulator** (test a scheme or rate change on the existing book: income and risk effect).

## 3. Build tracks (after a contracts task)
**A** IPM members, institutions, limits · **B** Pledges/releases + accrual + receipts · **C** Optimiser (pure, property-tested) · **D** Investors + payouts + TDS + statements · **E** Treasury view, funding check, forecast, investor balance · **F** Profit per loan, simulator, more-business lists · **G** Integration.

## 4. Gate
Cost of funds equals a manual calculation on worked examples; optimiser never breaches a limit (property tests); funding-check hard block; two-person investor recording; all green in CI.

## 5. Open questions for DigitalVetri
1. Pledge interest at institutions: does MMGC want per-institution rate cards (admin-entered) only, or also per-pledge negotiated rates? (Proposed: both — card default, override per pledge with reason.)
2. Investor TDS: confirm it is set per investor by Accounts with the CA's guidance (proposed), not computed from a fixed section.
3. Win-back opt-in: captured at registration (Stage 2 field) or later by WhatsApp reply? (Proposed: a consent field on the customer with date/source.)
