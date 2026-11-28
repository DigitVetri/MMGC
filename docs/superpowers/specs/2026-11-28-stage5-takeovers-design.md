# Stage 5 — Takeovers & takeover funding — Design

- **Date:** 28 Nov 2026 · **Status:** draft for DigitalVetri review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (stage 5)
- **Primary source:** proposal PDF §7.2 (takeover, 5 steps, money-at-risk), §7.3 (takeover funding), §11.2 (funding check before approval), §11.6 (takeover intelligence), §15 (AI reads lender receipts).
- **Depends on:** Stage 2 (customers, KYC, documents, AI reader), Stage 3a (appraisal, workflow, payout, ledger, booking), Stage 3b (gold purchase), Stage 4 (custody hand-overs, freeze). Funding check source data arrives with Stage 7 (until then the hook shows cash/bank balances from the ledger).

## 1. Decisions (28 Nov 2026)

| Topic | Decision |
|---|---|
| KYC before paying the other lender | **Hard block** — no payout to the existing lender until the customer's KYC is verified **and** the takeover is approved. No override. |
| Gold handling | Gold lots weighed + photographed at each hand-over (no packets/seals/QR — Stage 4 decision). |
| Ageing / escalation thresholds | Admin settings (hours), no assumed MMGC values. |

## 2. Scope

### 2.1 Takeover journey (PDF §7.2)
1. **Lender receipts**: staff photograph each receipt (customer may have several loans at the other lender); AI reader (when on) reads lender, loan no., weights, closing amount with confidence → staff confirm; manual entry otherwise. Lender master (banks, NBFCs, pawn brokers, with branch).
2. **Estimate**: eligibility from the receipt weights (declared) under each active scheme at today's approved rate; **money that will be at risk** = total closing amounts + charges; **funding check** (PDF §11.2) — available today, from which source, at what cost (Stage 7 fills sources; hook now).
3. **Approval** (workflow chain for TAKEOVER) — KYC-verified precondition enforced at raise and at payout.
4. **Pay the existing lender** — two-person payout (3a), mode bank/cash/DD with proof; **money-at-risk record opens** at payout.
5. **Runner collects the gold** (Stage 4 field flow): weight, photos, location at the lender; mismatch vs receipt weights beyond tolerance → freeze + OH alert.
6. **Re-appraisal** (3a appraisal) at MMGC → **conversion** into a gold loan (3a booking), a gold purchase (3b), or takeover funding (2.2). Money-at-risk closes **only** when conversion completes (DB-enforced state machine).

### 2.2 Takeover funding (PDF §7.3)
MMGC funds the release so the customer moves to a **new lender**, which repays MMGC: expected repayment (amount, date, new lender), exposure tracked; aged **hourly**; late → escalation to OH and MDs; repayment posting closes it (ledger).

### 2.3 Money-at-risk control
Opens at payout; aged **every hour** (worker); thresholds per setting → My actions to owner → department head → OH → MDs; dashboard tile "money at risk" with age buckets; cannot close without the gold secured (converted loan booked, purchase completed, or funding repaid). Every state change audited.

### 2.4 Takeover intelligence (PDF §11.6)
Each takeover records lender, rate, amount, outcome → report: which lenders' customers switch, at what terms, conversion rates.

### 2.5 Permissions
`takeover.raise`, `takeover.approve` (via chain), `takeover.payout.prepare/check` (Accounts, two people), `takeover.collect` (runner), `takeover.convert`, `takeoverFunding.manage`, `lenders.manage`, `moneyAtRisk.view`.

## 3. Build tracks (after a contracts task)
**A** Lender master + receipts (+ AI read & confirm) · **B** Takeover state machine + money-at-risk + hourly ageing/escalation · **C** Conversion paths (loan / purchase / funding) · **D** Takeover funding + new-lender repayment · **E** Intelligence report + dashboard tiles · **F** Integration (full 3-party E2E at 6 viewports + axe; whole-stage review).

## 4. Gate
Money-at-risk cannot close without the gold secured (service + DB tests over every path); KYC hard block tests; hourly ageing/escalation tests with a fake clock; full journey E2E with a balanced ledger; all green in CI.
