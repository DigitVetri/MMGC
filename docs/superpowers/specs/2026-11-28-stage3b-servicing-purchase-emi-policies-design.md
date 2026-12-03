# Stage 3b — Servicing, gold purchase, non-gold EMI loans, auto-approval policies — Design

- **Date:** 28 Nov 2026 · **Status:** draft for DigitalVetri review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (stage 3); builds on `2026-11-28-stage3a-lending-core-design.md`.
- **Primary source:** proposal PDF §7.4 (servicing live loans), §7.5 (gold purchase), §7.8 (non-gold loans), §9.1 (top-up when gold rises), §11.6 (renewal offers, scheme simulator — simulator in Stage 7), §12 (policy auto-approval engine + safeguards), §10.1 step 3 (UPI QR on receipts — plain UPI per Stage 6 decision).
- **Rule policy:** anything the PDF doesn't state is an admin setting; where the choice changes money, the admin must choose (no pre-selected default).

## 1. Decisions (28 Nov 2026)

| Topic | Decision |
|---|---|
| Vehicle loans | **Full vehicle record**: registration no., make/model, year, chassis no., engine no., RC + insurance documents, hypothecation-noted flag, insurance expiry alerts, vehicle status (WITH_CUSTOMER / REPOSSESSED / PARKED) + location. |
| Purchase consent | **Signed consent form photo**: branded form (jewels, weights, rate, deductions, net), customer signs, staff upload the photo, a second staff member confirms. |
| Policies | **Policy types with set conditions** (one per PDF §12 case); MD fills conditions; more types can be added later. |
| Money rules (admin, no default) | part-release pricing rule; whether interest must be cleared before part release / top-up / closing; renewal treatment of unpaid interest (must pay vs capitalise); payment allocation order; overpayment handling (customer credit vs refund); EMI method (FLAT / REDUCING) and EMI day rule; foreclosure charge rule for EMI loans; gold-purchase deductions list. |

## 2. Scope

### 2.1 Payment posting (PDF §7.4 Interest; §10.1 steps 3–4)
Counter payment for any loan: mode CASH / UPI (UTR) / BANK (ref) + optional proof; cash-limit hard block; amount allocated per the scheme's allocation order (shown before confirm, "explain" view); ledger posting; PAYMENT loan event with the split; receipt PDF with per-loan **plain UPI QR** for the next due; `wa.me` receipt message. Overpayment per the scheme rule (credit held on the customer, usable on another loan via an approved **adjustment between loans**, or refund via two-person payout). Back-dating only within the open day; older needs OH approval (parent §7.1). Reversal = approved reversing event + ledger reversal, never delete.

### 2.2 Top-up (PDF §7.4, §9.1, §12)
Eligibility = (current gold value × scheme max LTV) − outstanding (per the admin's interest-clearing rule); "eligible customers" list (rises with gold rate); request → policy check → approval chain → two-person payout → TOP_UP event + ledger; new agreement addendum PDF.

### 2.3 Part release (PDF §7.4)
Staff select jewels to release; the system computes the payment needed so the remaining gold satisfies the admin's part-release rule (e.g. remaining LTV ≤ scheme max) plus any interest the rule requires; approval per chain; payment posting → PART_RELEASE event + jewels leave the gold lot (lot reference weight and photos updated) (custody hand-back handled with Stage 4's custody flow; until Stage 4, a hand-back record with photo + two staff). Pledged-gold hook: if the gold lot is pledged (Stage 7), a pledge-release task is raised and the release waits for it.

### 2.4 Closing (PDF §7.4)
Amount to the day (principal + interest + penal − credits, minimum-days rule applied) with the explain view; payment posting → CLOSURE event; jewels handed back (photo, two staff; AI photo match is Stage 10); closure slip PDF; pledged-gold hook as above; documents checklist "with customer" updated.

### 2.5 Renewal (PDF §7.4, §11.6)
Offered at maturity (list + reminder queue entry); same gold, re-valued at today's approved rate; new loan (new sub-head or same per admin setting) under a chosen active scheme; unpaid interest handled per the admin's renewal rule; policy check (clean history, safe LTV); RENEWAL events on old and new loans + ledger; new agreement.

### 2.6 Gold purchase — "for sale" (PDF §7.5)
Jewels appraised (3a appraisal), value at latest approved rate minus the admin's deductions list (each % or fixed, shown line by line), any outstanding loan netted off (closing computed as 2.4), consent form signed + photographed + second-staff confirmation, **MD approval**, two-person payout of the net, gold moves to **stock** (status FOR_SALE, location; custody record — Stage 4 chain), ledger postings (stock asset, payout).

### 2.7 Non-gold loans — unsecured / bike / car (PDF §7.8)
Schemes with EMI settings (method REDUCING — MMGC 1.8 (amended 1 Dec 2026; was "FLAT / REDUCING — admin choice"); tenure months; EMI day rule; rounding; foreclosure rule; bounce/late charge rule). Booking via the same request → approval → two-person payout; **EMI schedule** generated and stored (rebuildable from terms); payments allocate per schedule; overdue tracking (feeds Stage 6 queues); foreclosure quote; vehicle record per decision + RC/insurance in the documents checklist; insurance-expiry reminders into the reminders queue.

### 2.8 Auto-approval policies (PDF §12)
Policy types: **INTEREST_UPI_POSTING** (UTR verified by a person until Stage 11's gateway), **TOP_UP** (KYC verified, no overdue in N months, LTV after top-up < X %, amount < ₹Y), **RENEWAL** (same gold, clean repayment history over N months, LTV < X %), **REPEAT_CUSTOMER_GOLD_LOAN** (≥ N previous closed loans, amount < ₹Y, LTV < X % → OH-only, skipping the MD step). Safeguards (PDF §12.2): MD-only create/change (versioned, audited), any MD can pause instantly, each auto-approval stores policy version + the exact data used, daily auto-approval report to OH and MDs, policies never move gold, money always released by Accounts with a second person checking, MMGC starts with **no policies**. Implements the 3a `evaluatePolicies` hook.

### 2.9 Permissions
`payments.post`, `payments.reverse.request`, `adjustment.request`, `topup.request`, `partRelease.request`, `closing.request`, `renewal.request`, `purchase.request`, `purchase.approve` (MD), `emiLoan.request`, `vehicle.manage`, `policies.manage` (MD), `policies.pause` (MD).

### 2.10 Carried over from the Stage 3a final review (30 Nov 2026)
- **Assign a scheme to imported loans (3a money review M-1).** `loans.opening_anchor` (and the imported loan's scheme) has no writer yet, so every imported loan shows its sheet balance. Build the "assign scheme to imported loans" screen: MD-only, two-person, audited (it changes money). It also asks, with no default, whether the sheet's pending interest already includes the import date under "both days charged" (open question in the decisions doc).
- **Posting interest (3a money review M-7).** The ledger's "interest = engine interest" test covers PAISA rounding only. With PER_STATEMENT rounding to RUPEE / RUPEE_UP the engine's interest at a date is `round(pending)`; 3b posts the **difference** (engine interest − interest already receivable), never the pending interest again.
- **Opening balances (3a money review I-2).** A reversed opening balance is never posted again from the same loan event; a corrected figure comes from a new event (an ADJUSTMENT here, or a corrected import).

## 3. Build tracks (after a contracts task)
**A** Payments + allocation + receipts + adjustments + reversals · **B** Top-up + renewal · **C** Part release + closing + hand-back · **D** Gold purchase + stock + consent · **E** EMI engine (domain, property-tested) + non-gold loans + vehicles · **F** Policy engine + editor + daily report · **G** Integration (E2E journeys at 6 viewports + axe; whole-stage review).

## 4. Gate
Domain property tests for allocation, EMI (REDUCING — MMGC 1.8; schedule sums = principal + interest, rounding settles on the instalment the scheme names — contract AM-3), part-release and closing calculations, with hand-computed worked examples per admin option; every journey E2E with a balanced ledger; policy auto-approval stores its evidence and can be paused; all green in CI.
