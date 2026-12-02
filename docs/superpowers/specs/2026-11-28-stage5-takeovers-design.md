# Stage 5 — Takeovers & takeover funding — Design

- **Date:** 28 Nov 2026 (first draft) · **Rewritten:** 3 Dec 2026 (overnight) · **Status:** draft 3 Dec 2026 (overnight) — for PO review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (§5 stage 5: "3-party takeover journey, lender receipts, money-at-risk (hourly ageing, escalation), takeover funding, conversion"; gate "Money-at-risk cannot close without the gold secured").
- **Builds on:** Stage 2 (customers, KYC, documents, AI reader, referral partners), Stage 3a (appraisal, valuation, workflow chains + SLA escalation, payouts with two people, ledger, booking, templates), Stage 3b (gold purchase, payout-completion dispatcher, request-type registry, `document_jobs` outbox), Stage 4 (gold lots, custody kernel, runner leg, offline field app, freeze / unfreeze, transit alerts). Stage 5 starts only when Stage 4 **and** 3b are merged on main.
- **Execution plan:** `.superpowers/sdd/stage5/s5-plan.md`.

## 0. Sources and precedence

1. **The proposal PDF** (text: `.superpowers/sdd/proposal.txt`) — wins over everything except a product-owner decision.
2. **Product-owner (PO) decisions:** `docs/decisions-2026-11-28-later-stages.md`, PO answers `docs/client-questions/source/v7/po-answers.json`, and the PO decisions of 2–3 Dec (one company, no cheques, one MD changes settings alone, Tamil/English papers per customer, AI only suggests).
3. **Settings build list** (`docs/client-questions/source/v4/settings-list.json`, sheet stage5): every item is a **REQUIRED** MD setting with **no default**; every listed option is built. Cited as "SL 5#n".
4. **DigitalVetri internal defaults** (`docs/client-questions/source/v3/defaults/stage5.json`): DigitalVetri's chosen value, seeded and changeable in Settings, labelled "DigitalVetri default — change in Settings". Cited as "DV 5.nnn". A DV value that would move money or let money out is **not** seeded: it becomes REQUIRED and the DV value is only shown as the suggested option.
5. Anything else: an MMGC money or business rule → a REQUIRED MD setting with no default; an engineering choice → the safest, simplest option. Both are listed in §15.

Client questions MMGC answers on 3 Dec are cited as **S5-Q1 … S5-Q5** (sheet `docs/client-questions/source/v7/short/stage5.json`) and cross-stage ids (S3-Q16, S8-Q5, S10-Q1). §14 says how each answer becomes configuration.

## 1. Decisions

| Topic | Decision | Source |
|---|---|---|
| KYC before paying the other lender | **Hard block, no override**: no payout to the existing lender until the customer's KYC is verified **and** the takeover is approved. Checked at raise, at payout prepare and at payout check. SL 5#5 offers softer options; the PO decision wins (§15 item 1). | Decisions 28 Nov |
| Gold handling | No packets, seals or QR labels. The collected gold becomes a **gold lot**, weighed and photographed at every hand-over; a mismatch freezes it. | Decisions 28 Nov (Stage 4) |
| Ageing / escalation thresholds | MD settings in hours, no assumed MMGC values. | Decisions 28 Nov |
| Which MMGC bank account pays each lender | **Accounts picks the paying account at each takeover payout and can switch if one is frozen.** Build: an account picker on the lender payout + an "unavailable (frozen)" flag on MMGC's bank accounts. | PO answer v6 stage5 Q1 |
| Who pays the takeover-funding charge | **MD setting**: customer / new lender / shared / none. | PO answer v6 stage5 Q5 |
| Payment modes | Cash, UPI, bank transfer only. **No cheques, no DD.** | PO 2 Dec (v6 stage8 Q2) |
| One company | AP, GRC and MAX are brands (concerns) of one MMGC company; no inter-company logic. | PO 2 Dec |
| Settings | One MD changes a setting alone and it is live at once (no second-MD confirmation). | PO 2 Dec |
| Customer papers and messages | Tamil and English kept separate, chosen per customer. DigitalVetri writes the wording; the MD checks it with the lawyer and approves it. A template is usable only once an MD has approved it (FINAL). | PO 2 Dec; S5 "4" removed as "wording" |
| AI | AI reads lender receipts and **only suggests**; a person confirms every figure. | PO 2 Dec; PDF §15 |
| WhatsApp / SMS | `wa.me` click-to-chat with the message filled in until Stage 11; alerts are in-app action items. | Parent spec §1 |

## 2. Scope from the PDF, section by section

| PDF § | What it says (short quote) | What Stage 5 builds |
|---|---|---|
| §2.1 | "Takeover: MMGC pays off the customer's gold loan at another lender, collects the released gold and re-appraises it"; "Takeover funding: MMGC funds the release so the customer can move the loan to a new lender, and is repaid from that lender's disbursement" | Both services as guided journeys (§4). |
| §3 | "Assisted — AI reads a lender's receipt; staff confirm the figures"; "Releasing money from MMGC's accounts, always with a second person checking" | AI read + confirm (§4.2); two-person lender payouts (§4.4). |
| §6 | "the funding check" runs automatically; "Every step is timed … reminds the person responsible, then their department head, then the OH" | Funding snapshot at approval (§4.3); timed steps via the 3a chain + money-at-risk ladder (§4.5). |
| §7.2 step 1 | "Staff photograph each lender receipt; the system reads the lender, weights and closing amount" | Receipts per lender loan, AI read, confirm (§4.2). |
| §7.2 step 2 | "estimates eligibility, shows the money that will be at risk and confirms funds are available from the cheapest source" | Estimate under every active scheme, money-at-risk preview, funding snapshot (Stage 7 adds "cheapest source" — §13). |
| §7.2 step 3 | "After approval, MMGC pays the existing lender and a money-at-risk timer starts" | Lender payout (two people) opens the money-at-risk record in the same transaction (§4.4). |
| §7.2 step 4 | "A runner collects the gold using the field app — weight, seal, photo and location recorded; any mismatch freezes the packet and alerts the OH" | Stage 4 runner leg TAKEOVER_COLLECTION from the lender; weight, photos, GPS; mismatch → freeze + OH (seal replaced by weight + photos, decision 28 Nov) (§4.6). |
| §7.2 step 5 | "re-appraised and the takeover is converted into a gold loan, a sale, or takeover funding. The money-at-risk record closes only when the conversion is complete" | Re-appraisal (3a), conversion to loan / sale (3b purchase) / funding; DB-enforced close rule (§4.7). |
| §7.2 diagram | "Takeover flow · 3 parties, 10 steps"; "It is aged every hour and escalated automatically if it stays open too long" | Hourly worker job and escalation ladder (§4.5, §9). |
| §7.3 | "The system tracks the expected repayment, ages the exposure every hour, and escalates to the OH and MDs if repayment is late"; "raises the alarm the moment it is late" | Takeover funding with expected repayment, hourly ageing, late alarms, repayment posting (§4.8). |
| §8.3 | Documents grouped by "… takeover …" | Takeover documents filed under the TAKEOVER category of Customer 360 (§10). |
| §11.1 | "money paid out in open takeovers" | `openMoneyAtRisk(db, asOf)` for the Stage 7 treasury view (§3, §13). |
| §11.2 | "When a takeover … reaches approval, the approver sees whether the money is available today, from which source, and at what cost" | Stage 5: available balances per account (show only). Stage 7: source, cost and the hard block (§13). |
| §11.6 | "Takeover intelligence: every takeover records the lender, rate and amount, so MMGC learns which lenders' customers switch and on what terms" | Intelligence report (§11). |
| §13.1 | "every payment is prepared by one Accounts Executive and checked by another" | Lender payouts and funding refunds use the 3a payout rules. |
| §15 | Document reader reads "lender receipts"; "Ask MMGC-360 — Which takeovers are still waiting at Indusind Bank?" | Reader in Stage 5 (via the Stage 2 AI provider); "Ask" is Stage 10 (§13). |
| §16.2 | "Capture a three-lender takeover: 30 minutes → about 8 minutes" | One case covers several lenders (DV 5.007) with AI-filled receipts. |
| §16.3 / §5.1 | "one takeover that goes wrong … can be worth more than a year of the other gains"; dashboard shows "money at risk" | Money-at-risk tile with age groups (§11). |
| §17 | "No one can both request and approve, or both pay and check" | Two-person rules in service and DB (§6). |

## 3. Data model

All money in bigint paise, weights in mg, rates in bps, business dates IST. Names below are the contract's; the plan (§3) lists every guard.

### 3.1 New tables
| Table | Purpose | Key DB guards |
|---|---|---|
| `lenders` | Other lenders: kind (BANK, NBFC, PAWN_BROKER, PRIVATE_MONEYLENDER, OTHER), name, branch, town, contact, `is_source` (customers come from it), `is_new_lender` (repays MMGC in funded takeovers), status NEW_UNCHECKED → ACTIVE / INACTIVE, `do_not_take_over` warning flag + reason (DV 5.035), usual release time | kind must be allowed by `takeover.lenderTypes` (service); added_by ≠ approved_by; never deleted |
| `lender_payment_accounts` | A lender's bank account (IFSC, encrypted account number, last 4 shown) or UPI id; proof document; `recorded_by`, `verified_by` | verified_by ≠ recorded_by (DV 5.033); set-once; a change is a new row + the old one retired (DV 5.034); never deleted |
| `takeovers` | One case: ref `TKO000001`, customer, branch, concern, raiser, expected outcome LOAN / SALE / FUNDING (DV 5.028), status, request id, `settings_snapshot` jsonb (estimate, fee, gap-days, lender charges, back-out rules copied at raise), switch reason (DV 5.142), referral partner, re-appraisal id, gold lot id | status forward only (trigger); one open takeover per customer (DV 5.015, partial unique); snapshot set once at submit |
| `takeover_lender_loans` | One line per loan at another lender: lender, lender loan no., loan date, rate, gross weight mg, item count, closing amount, lender charges, buffer, approval result per line (DV 5.074), paid amount, payout id, closure slip document | UNIQUE (lender, upper(lender loan no.)) among open takeovers (DV 5.029); compulsory fields (DV 5.038) NOT NULL at submit |
| `takeover_receipts` | Each receipt photo: document id, AI read (fields + confidence), confirmed_by / at, source MANUAL / AI | an AI-read value is used only once confirmed (PDF §15) |
| `takeover_receipt_jewels` | Jewels as listed on the receipt (DV 5.039): description, count, gross mg | append-only after submit |
| `takeover_enquiries` | Enquiries that never reach approval: lender, amount, drop reason (DV 5.143, 5.144) | — |
| `money_at_risk` | One per takeover: kind TAKEOVER / FUNDED_TAKEOVER, opened_at (payout check), amount (paid + charges paid for the customer), status OPEN / IN_RECOVERY / CLOSED, escalation level, closed_at, closing conversion | opened only in the transaction that marks a lender payout PAID; CLOSED only in the transaction that writes the completing conversion or the final funding repayment, and only when no jewel of the takeover lot is still owned by the takeover and the takeover's TAKEOVER_RECEIVABLE balance is 0 (deferred trigger) |
| `money_at_risk_events` | Append-only: OPENED, AMOUNT_ADDED (next lender paid), ESCALATED (level), PART_CONVERTED, LOSS_APPROVED, CLOSED | `forbid_mutation` |
| `takeover_conversions` | Each conversion: kind LOAN / SALE / FUNDING, loan id / purchase id / funding id, jewels, amount of the takeover receivable cleared | append-only; several per takeover (DV 5.120, 5.121) |
| `takeover_fundings` | Funded takeover: new lender, commitment document, expected amount, expected date, charge + payer split snapshot, status AWAITING / PART_REPAID / REPAID / LATE / CONVERTED_TO_LOAN / IN_RECOVERY, gold handed over at | expected amount > 0; status forward only |
| `takeover_funding_repayments` | Money in from the new lender: amount, mode BANK / UPI, UTR, proof, recorded_by, business date, ledger transaction | append-only; UNIQUE upper(UTR) among live rows; partial repayments allowed (DV 5.165) |
| `takeover_openings` | Takeovers already running at go-live (S5-Q4): recorded by one person, confirmed by another | recorded_by ≠ confirmed_by; creates the takeover + money-at-risk in the confirm transaction |

### 3.2 Changes to existing tables
- `ledger_accounts` + `unavailable` (bool), `unavailable_reason`, `unavailable_by`, `unavailable_at` — PO decision. A payout cannot be prepared or checked from an unavailable account (service + trigger). Set and cleared by Accounts, audited.
- `payouts` + `beneficiary_lender_account_id`, `takeover_lender_loan_id`. The `payouts_beneficiary` CHECK widens: a BANK / UPI payout names exactly one of the customer's vault account or a verified lender payment account; a LENDER beneficiary must use a lender account. The UNIQUE (request, round) widens to (request, round, lender loan) for purpose TAKEOVER_LENDER, so one takeover pays several lenders.
- Request types (seeded, placeholder chains, amount limits from REQUIRED settings): **TAKEOVER**, **TAKEOVER_FUNDING**, **TAKEOVER_EXCEPTION** (shortfall, weight difference — approver by ₹ value), **TAKEOVER_LOSS**, **TAKEOVER_PAYMENT_CORRECTION**. No auto-approval policy type for takeovers (SL 5#3 "never approved automatically").
- Document types: LENDER_RECEIPT, LENDER_CLOSURE_SLIP, TAKEOVER_UNDERTAKING, LENDER_AUTHORITY_LETTER, TAKEOVER_ACK, FUNDED_TAKEOVER_AGREEMENT, NEW_LENDER_COMMITMENT (category TAKEOVER, exists since Stage 2). Template kinds for the generated ones.
- `purchase_source` + TAKEOVER_LOT (a sale conversion through 3b purchase).
- Settings: `sla.hours.takeoverOpen` (Stage 1 assumed default 48 h) stays readable but is **no longer read**; replaced by REQUIRED `takeover.escalation` (same pattern as Stage 4's `sla.hours.goldInTransit`).

### 3.3 Custody additions (Stage 4 reserved most of them)
- Used as reserved: party kind EXTERNAL_LENDER, event kind COLLECTION (first event of a lot), purpose TAKEOVER_COLLECTION (leg EXTERNAL_LENDER → STAFF).
- New: lot owner kind **TAKEOVER** (the lot exists before any loan); lot-change kind **TAKEOVER_CONVERSION** (owner TAKEOVER → LOAN / STOCK, per jewel set); purpose **TAKEOVER_FUNDING_DELIVERY** (leg STAFF → EXTERNAL_LENDER, ends RELEASED) and event kind **RELEASE_TO_LENDER**.
- The COLLECTION event's reference is the **receipt gross weight**; it is compared using `takeover.collectionTolerance` (the kernel gains a per-purpose tolerance for COLLECTION only). A difference beyond it freezes the lot in the same transaction (PDF §7.2 step 4). The kernel stays the only writer of lot state. Stage 5 registers its release gate with `custodyReleaseGate`.

### 3.4 Ledger
- Account kind **TAKEOVER_RECEIVABLE** (asset): money paid to other lenders for a customer, cleared by conversion or repayment.
- Transaction kinds **TAKEOVER_PAYOUT** (Dr TAKEOVER_RECEIVABLE, Cr the paying BANK / CASH), **TAKEOVER_CONVERSION** (Dr LOAN_PRINCIPAL or STOCK_GOLD, Cr TAKEOVER_RECEIVABLE; extra cash Cr BANK / CASH), **TAKEOVER_FUNDING_REPAYMENT** (Dr BANK, Cr TAKEOVER_RECEIVABLE + FEE_INCOME + GST_PAYABLE per settings), **TAKEOVER_LOSS** (reserved; the write-off itself is Stage 6 / 8). One posting per (kind, source).

## 4. Flows

### 4.1 Raise (counter or field)
Staff (DV 5.026; field staff may start at the customer's home, DV 5.027) find or register the customer (Stage 2) and choose **"What does the customer want? → Takeover"**. Checks at raise: KYC verified (hard block, §1), eligibility per `takeover.eligibility` (SL 5#2), one open takeover per customer (DV 5.015), the lender kind allowed (`takeover.lenderTypes`, SL 5#1), money limits (`takeover.moneyLimits`, SL 5#4). One case covers every lender of the customer (DV 5.007), can be paid over several days (DV 5.008), the customer picks which loans (DV 5.009), each loan closed fully at the other lender (DV 5.010). A lender not in the list is added "new — not checked"; the OH approves it before any payment (DV 5.031, 5.032). A lender flagged "do not take over from" shows a warning only (DV 5.035). A duplicate open lender loan number is refused (DV 5.029). An enquiry that stops here is recorded with its reason (DV 5.143, 5.144).

### 4.2 Receipts (PDF §7.2 step 1, §15)
Per lender loan: photograph the receipt; when `takeover.aiReadReceipts` is on (SL 5#24), the Stage 2 AI reader fills lender, loan no., date, weights, items and closing amount with a confidence score; low-confidence fields are highlighted; a person confirms every figure before it is saved. Off or unset → staff type every figure. The compulsory fields (DV 5.038) must be present; jewels are listed one by one where the receipt lists them (DV 5.039); a lost receipt is replaced by the lender's duplicate or statement (DV 5.043). Name differences between the receipt and Aadhaar are accepted by Compliance with a note (DV 5.024).

### 4.3 Estimate, money at risk, funding snapshot (PDF §7.2 step 2, §11.2)
- **Estimate** = receipt gross weight × `takeover.estimate.countPercent` − stones per `takeover.estimate.stoneDeduction`, valued at today's approved rate at the purity basis of `takeover.estimate.purityBasis` (SL 5#9), then the eligible amount under every active scheme through 3a `eligibilityForSchemes` (one calculation), capped by `takeover.loanTerms` (SL 5#8). The estimate must cover the payment by `takeover.estimate.minCoverPercent` or the shortfall rule applies (`takeover.shortfall`, SL 5#10).
- **Money that will be at risk** = Σ closing amounts + lender charges + buffer (per `takeover.lenderCharges`, SL 5#13); after payment the record also shows interest due to MMGC since the payment (DV 5.053).
- **Funding snapshot** (`fundingSnapshot`): the balance of every active MMGC cash and bank account, unavailable accounts marked; Accounts choose (DV 5.068). **Show only, no block in Stage 5**; the Stage 7 funding check adds source, cost and the PDF's hard block.
- Every number has its "explain" view (PDF §5.3).

### 4.4 Approve and pay the lender (PDF §7.2 step 3, §13.1)
- **Approval:** request type TAKEOVER (or TAKEOVER_FUNDING when the expected outcome is funding). The one-screen summary shows customer, KYC, each lender line, estimate per scheme, money at risk, funding snapshot, warnings. The chain's approver depends on the total paid to lenders per `takeover.approvalLimits` (SL 5#3, REQUIRED). The approver may approve some lenders and reject others (DV 5.074) but may not change amounts — send back instead (DV 5.075, 5.076). An approval lapses if no lender is paid within the validity (DV 5.072). Cancel before payment: raiser or OH with a reason (DV 5.077). Staff tell the customer; no automatic message (DV 5.078).
- **Documents before payout:** the TAKEOVER (or TAKEOVER_FUNDING) checklist in `documents.checklists` must be saved by an MD (SL 5#6, REQUIRED — no checklist, no payout).
- **Lender payout** (head-office Accounts, two people, DV 5.082): one payout per approved lender line, purpose TAKEOVER_LENDER, beneficiary = the lender's verified payment account (never the customer's account), mode allowed by `takeover.paymentModes` (SL 5#15; BANK / UPI / CASH within its cap and `cash.limits`). **Accounts picks the paying account**; unavailable accounts are never offered; to switch after preparing, Accounts cancels the prepared payout with a reason and prepares from another account (PO). KYC is checked again (hard block). No payment after the cut-off time (DV 5.083). Proof: UTR and the lender's receipt or closure slip (DV 5.085). Back-dating up to 1 day needs OH approval; the timer runs from the real payment time (DV 5.139).
- **On payout check (one transaction):** payout PAID → TAKEOVER_PAYOUT posting → the lender line marked paid → `money_at_risk` OPENED (or AMOUNT_ADDED for the next lender) → items for Accounts to confirm with the lender that the money arrived before the runner sets out (DV 5.084) → audit last.
- **Closing figure higher on the day:** Accounts may pay up to `takeover.overpayTolerance` (SL 5#14) more; above it the case goes back to the raiser and the chain runs again. A lender refund comes to MMGC's bank and reduces the customer's amount (SL 5#14 option, chosen in the setting).
- **Failed transfer:** Accounts re-check the account and pay again with a fresh two-person check; money at risk stays open; the OH is told (DV 5.087).
- The customer gets an acknowledgement: printed and signed, plus `wa.me` (DV 5.090).

### 4.5 Money at risk — hourly ageing and escalation (PDF §7.2, §6)
Worker `takeover-money-at-risk-watch` runs every hour, every day (DV 5.110). Ladder from `takeover.escalation` (SL 5#19, REQUIRED): case owner (the raiser, DV 5.112) → department head → OH → MDs after the set hours; at the MD level the alert repeats every 6 hours until closed (DV 5.109). Unset → the list and tile still show each record's age; no escalation; MDs get `takeover.settingsMissing`. A lender that delays the release after being paid: the OH follows up, MDs alerted after 4 hours, lawyer's letter after 3 days (DV 5.100). Who sees the list: MDs, OH, Accounts, and each raiser for their own cases (DV 5.115). Age groups on the dashboard: under 6 h / 6–24 h / 1–3 days / over 3 days (DV 5.113).

### 4.6 Runner collects the gold (PDF §7.2 step 4)
Collector roles and whether the customer goes along per `takeover.collection` (SL 5#16); two staff above an amount and a runner cash cap per `takeover.transitSafety` (SL 5#17; insurance cover in transit is Stage 4's `insurance_policies`). The runner opens the case on the field app (Stage 4, offline-capable) and records a **TAKEOVER_COLLECTION** leg from the lender: weighed gross, photos, GPS; if the lender does not allow weighing inside, immediately outside with location (DV 5.097). The first custody event (COLLECTION) creates the takeover's gold lot (owner TAKEOVER, reference = receipt weights). A difference beyond `takeover.collectionTolerance` (SL 5#18) **freezes the lot and alerts the OH** (and MDs, Stage 4 kernel). Whether the takeover may go on with the lower weight is a TAKEOVER_EXCEPTION decision (OH up to the set ₹ difference, MD above, SL 5#18); unfreezing follows Stage 4 (OH proposes, a different MD confirms). The runner takes the gold to the branch that raised the case (DV 5.101) with Stage 4's transit alerts (DV 5.102). On arrival the customer signs the list of jewels received (DV 5.103).

### 4.7 Re-appraisal and conversion (PDF §7.2 step 5)
- **Re-appraisal** (3a appraisal on the takeover lot) within 4 working hours of arrival (DV 5.116), by a different appraiser from the estimate where staffing allows (DV 5.117).
- **Gap below payoff** (at estimate or re-appraisal): per `takeover.shortfall` (SL 5#10) — the customer pays the gap (before payment or within N days), an MD exception (TAKEOVER_EXCEPTION), or refusal / a sale. Extra cash above the payoff only after re-appraisal, or the same day up to a % (same setting).
- **To a gold loan** (DV 5.118: no fresh approval when within the approved amount and LTV; else a new approval round): staff may split into several loans and schemes (DV 5.120). Principal = payoff cleared + lender charges per `takeover.lenderCharges` + takeover fee per `takeover.fee` (SL 5#11) + extra cash. Booking reuses 3a booking (`bookGoldLoan` with source TAKEOVER) inside a two-person step: with extra cash, the payout check of the extra cash books the loan; without, a two-person conversion confirm books it. The ledger clears TAKEOVER_RECEIVABLE into LOAN_PRINCIPAL. The loan's start for interest follows `takeover.gapDaysInterest` (SL 5#12): dated from the payment day, or from booking, or a separate monthly charge. The lot's owner moves TAKEOVER → LOAN by a TAKEOVER_CONVERSION lot change.
- **To a sale** (PDF §7.5 via 3b purchase, source TAKEOVER_LOT): value from the latest approved rate and deductions, the takeover receivable netted off (plus gap-days interest if `sameOnSale`), consent recorded, MD approval as for any purchase (DV 5.123). Part loan / part sale is allowed (DV 5.121). Lot change TO_STOCK.
- **To takeover funding:** §4.8.
- **Money at risk closes** only in the transaction of the last conversion, when every jewel of the lot has left owner TAKEOVER and the takeover's receivable is 0 (DB). Customer dies before booking: gold held, deceased-borrower process (Stage 8) (DV 5.132).

### 4.8 Takeover funding (PDF §7.3)
Allowed only when `takeoverFunding.enabled` is on (REQUIRED; S5-Q3 — the lawyer confirms it is allowed). The new lender is a `lenders` row marked new lender. Its written commitment is required per `takeoverFunding.commitment` (SL 5#27); a three-party letter where the lender agrees (DV 5.156). The charge per `takeoverFunding.charge` (SL 5#26) and who pays it per `takeoverFunding.chargePayer` (PO). Expected repayment: amount and date. The new lender repays into MMGC's bank account (DV 5.164); Accounts record each repayment with its UTR and proof (parts allowed, DV 5.165). The gold is handed to the new lender per `takeoverFunding.commitment.handOver` (only after the payment shows in MMGC's bank, or against transfer proof) through a TAKEOVER_FUNDING_DELIVERY hand-over (weighed and photographed; lot RELEASED). Ageing every hour; late → OH after 4 h (DV 5.159), MDs after 24 h (DV 5.160), repeating every 6 h until repaid (DV 5.161). Late, short or rejected per `takeoverFunding.lateHandling` (SL 5#28): convert to an MMGC gold loan, customer repays within N days then recovery, or the MD decides each case; any excess goes to the customer's bank within N days (a two-person payout). Money at risk closes when the funding is repaid in full.

### 4.9 Exceptions
- **Back-out after payment:** per `takeover.backOut` (SL 5#20, S5-Q1): the customer pays the amount paid + interest from the payment day + charges to get the gold; MMGC holds the gold meanwhile; sale of the gold only after the set days unpaid **if** the lawyer allows it, else court order only. If the lender returns the money instead: nothing / interest for the days / a fixed charge.
- **Loss** (fake gold, auctioned by the lender, customer absconds): TAKEOVER_LOSS request approved per `takeover.lossApproval` (SL 5#21, one MD or both MDs). The money-at-risk record becomes IN_RECOVERY (stays open, hourly repeats stop, monthly list to MDs) and is handed to legal recovery: Stage 6 `openRecoveryCaseFromTakeover`; until Stage 6, an item to the MDs.
- **Correcting a recorded lender payment:** TAKEOVER_PAYMENT_CORRECTION, approvers per `takeover.approvalLimits.paymentCorrection` (SL 5#3); a correction is a reversing posting, never an edit.

### 4.10 Takeovers already running at go-live (S5-Q4)
Accounts record each open takeover (customer, lender lines, amount paid, payment date, where the gold is); the OH confirms (two people). Confirming creates the takeover in its real state, opens money at risk from the real payment date, and posts the opening balance (agreed with the CA as part of the Stage 8 opening balances). If the gold is already at MMGC, the Stage 4 opening-lot registration records it.

## 5. Screens
- **Takeovers** nav section: `/takeovers` (my cases and all open cases by permission), `/takeovers/new` (journey: customer → lenders and receipts → estimate → documents → submit), `/takeovers/[id]` (timeline of every step with its age, lender lines, money at risk, documents, conversions), `/takeovers/money-at-risk` (list with age groups, owner, level reached), `/takeovers/funding` (funded takeovers, expected vs repaid, late), `/takeovers/intelligence` (§11), `/takeovers/opening` (§4.10), `/lenders` and `/lenders/[id]` (master, payment accounts, verify).
- **Approvals:** `approvals/summaries/takeover-summary.tsx` — one screen, every number explained.
- **Accounts:** lender payouts on the existing payouts screens with the paying-account picker; `/accounts/bank-accounts` gets the "unavailable" switch with a reason.
- **Field app** (`/field`, phone-first): "Collect from lender" card — lender, address, expected weight; weigh, photograph, GPS; one main action within thumb reach; works offline (Stage 4 queue).
- **Home / dashboard:** `MoneyAtRiskCard` (total open, count, age groups; opens the list). Stage 6 moves it onto the management dashboard.
- Phones: tables become cards; ≥ 44 px targets; light and dark; dates shown as "3 Dec 2026".

## 6. Permissions (role lists are proposals the controller confirms)
| Permission | Roles |
|---|---|
| `takeover.view` (branch-scoped; raisers see their own cases, DV 5.115) | MD, OH, ACCOUNTS, OPERATIONS, APPRAISER, COMPLIANCE, FIELD_RUNNER |
| `takeover.raise` (DV 5.026) | OPERATIONS, OH, FIELD_RUNNER |
| `takeover.receipt.confirm` | OPERATIONS, OH |
| `takeover.cancel` (DV 5.077) | raiser (own), OH |
| `lenders.add` (as NEW_UNCHECKED) | OPERATIONS, OH, FIELD_RUNNER |
| `lenders.manage` / `lenders.approve` (DV 5.031, 5.032) | OH, MD |
| `lenderAccounts.record` / `lenderAccounts.verify` (two people, DV 5.033) | ACCOUNTS / ACCOUNTS (another person) |
| `bankAccounts.setUnavailable` (PO) | ACCOUNTS |
| `takeover.pay.prepare` / `takeover.pay.check` | ACCOUNTS / ACCOUNTS (another person) |
| `takeover.collect` (and staff named per `takeover.collection`) | FIELD_RUNNER |
| `takeover.convert` | OPERATIONS, OH |
| `takeover.conversion.confirm` (no-cash conversion, second person) | ACCOUNTS |
| `takeover.backOut`, `takeover.loss.request` | OH |
| `takeoverFunding.manage` | OPERATIONS, OH |
| `takeoverFunding.repayment.record` | ACCOUNTS |
| `moneyAtRisk.view` (DV 5.115) | MD, OH, ACCOUNTS |
| `takeover.intelligence.view` (DV 5.146) | MD, OH |
| `takeover.opening.record` / `takeover.opening.confirm` | ACCOUNTS / OH |
Approval steps use the chain's step permissions (3a). Two-person rules (service **and** DB): raiser ≠ approver; payout preparer ≠ checker; lender account recorder ≠ verifier; lender adder ≠ approver; conversion preparer ≠ confirmer; opening recorder ≠ confirmer; collecting runner ≠ receiver at the branch (Stage 4).

## 7. Settings
"Unset" = no saved value. REQUIRED settings refuse with their own plain message ("The MD must set … in Settings") and raise `takeover.settingsMissing` for MDs (one per key; closes when set).

| Key | Shape | Kind | Source | While unset |
|---|---|---|---|---|
| `takeover.lenderTypes` | set of BANK, NBFC, PAWN_BROKER, PRIVATE_MONEYLENDER (MD approval per lender), OTHER | REQUIRED | SL 5#1 | no lender can be added; raise refused |
| `takeover.eligibility` | who (ANY_KYC_COMPLETE / EXISTING_ONLY / NEW_UP_TO ₹), customer overdue with MMGC (NOT_ALLOWED / MD_APPROVAL), loan in a relative's name (ALLOWED_WITH_KYC_AND_SIGNATURE / NOT_ALLOWED) | REQUIRED | SL 5#2 | raise refused |
| `takeover.approvalLimits` | OH up to ₹, one MD up to ₹, above: both MDs; funded: SAME or own limits; payment correction: Accounts Head + OH up to ₹, MD above | REQUIRED | SL 5#3 | submit refused |
| `takeover.moneyLimits` | per case min / max, per customer open, all open takeovers, all funded, per new lender, reserve never used (each ₹ or "no limit" chosen explicitly) | REQUIRED | SL 5#4 | raise refused |
| `documents.checklists` (TAKEOVER, TAKEOVER_FUNDING entries) | items per SL 5#6 (Aadhaar, PAN rule, photo, receipt photos, same-day closing statement, undertaking, authority letter, seen in person, other) | REQUIRED (no entry = refused) | SL 5#6 | payout refused |
| `takeover.branchCashAllowed` | NOT_USED / ALLOWED | REQUIRED | SL 5#7 | cash mode not offered |
| `takeover.loanTerms` | NORMAL_SCHEMES / TAKEOVER_SCHEMES_ONLY / LTV_CAP (bps) | REQUIRED | SL 5#8 | conversion to loan refused |
| `takeover.estimate` | count % of receipt weight, stone deduction %, purity basis (LOWEST_ON_RATE_LIST / PURITY_916), estimate ≥ % of payment | REQUIRED | SL 5#9 | estimate not shown; submit refused |
| `takeover.shortfall` | gap: CUSTOMER_PAYS_BEFORE_PAYMENT / CUSTOMER_PAYS_WITHIN_DAYS (n) / MD_EXCEPTION / REFUSE_OR_SALE; extra cash: AFTER_REAPPRAISAL_ONLY / SAME_DAY_UP_TO_PERCENT | REQUIRED | SL 5#10 | submit refused when the estimate is short; extra cash refused |
| `takeover.fee` | NONE / FIXED ₹ / PERCENT with minimum; GST % (CA, S8-Q5); taken from the new loan payout / other; refund if cancelled before payment: FULL / NONE / LESS ₹ | REQUIRED | SL 5#11 | submit refused |
| `takeover.gapDaysInterest` | LOAN_DATED_FROM_PAYMENT_DAY / NONE / SEPARATE_MONTHLY_RATE (bps); same amount deducted on a sale (bool) | REQUIRED | SL 5#12 | conversion refused |
| `takeover.lenderCharges` | bearer CUSTOMER_ADDED / CUSTOMER_PAYS_SEPARATELY / MMGC_ABSORBS; buffer ₹ (0 = none) | REQUIRED | SL 5#13 | submit refused |
| `takeover.overpayTolerance` | ₹ and %; the lower of the two applies; lender refund handling | REQUIRED | SL 5#14 | any amount above approval goes back to the approver |
| `takeover.paymentModes` | subset of BANK, UPI, CASH (cash cap ₹, never above `cash.limits`) — no cheque, no DD (PO) | REQUIRED | SL 5#15 | lender payout refused |
| `takeover.collection` | collector roles / named staff; customer goes along: WHEN_LENDER_REQUIRES / ALWAYS | REQUIRED | SL 5#16 | collection refused |
| `takeover.transitSafety` | two staff above ₹; runner cash at most ₹ | REQUIRED | SL 5#17 | collection refused |
| `takeover.collectionTolerance` | mg and %, portable scale at lender (bool), OH may accept up to ₹ of difference, MD above | REQUIRED | SL 5#18 | collection refused (no freeze threshold to use) |
| `takeover.escalation` | complete within h; owner after h; department head after h; OH after h; MDs after h (replaces `sla.hours.takeoverOpen`) | REQUIRED | SL 5#19 | ages shown, no escalation |
| `takeover.backOut` | interest % a month from payment day, charges, sale after N days unpaid **or** COURT_ORDER_ONLY (S5-Q1), lender returns money: NOTHING / INTEREST_FOR_DAYS / FIXED ₹ | REQUIRED | SL 5#20, S5-Q1 | back-out refused (gold held, MD item) |
| `takeover.lossApproval` | ONE_MD / BOTH_MDS | REQUIRED | SL 5#21 | loss request refused |
| `takeover.aiReadReceipts` | on / off | REQUIRED | SL 5#24 | staff type every figure |
| `takeover.referralCommission` | partners: NONE / FIXED ₹ / PERCENT; staff: recorded for Stage 9 | REQUIRED | SL 5#31, S5-Q5 | partner recorded, no commission figure |
| `takeoverFunding.enabled` | on / off | REQUIRED | S5-Q3 (decided overnight) | funded takeovers refused |
| `takeoverFunding.charge` | NONE / FIXED ₹ / PERCENT / MONTHLY_INTEREST (bps); GST % | REQUIRED | SL 5#26 | funded takeover submit refused |
| `takeoverFunding.chargePayer` | CUSTOMER / NEW_LENDER / SHARED (split %) / NONE | REQUIRED | PO (v6 stage5 Q5) | funded takeover submit refused |
| `takeoverFunding.commitment` | commitment: ALWAYS / ABOVE ₹; hand-over: AFTER_PAYMENT_IN_BANK / AGAINST_TRANSFER_PROOF | REQUIRED | SL 5#27 | funded takeover payout refused |
| `takeoverFunding.lateHandling` | after N days late: CONVERT_TO_GOLD_LOAN / CUSTOMER_REPAYS_WITHIN_DAYS then recovery / MD_DECIDES; excess refunded within N days | REQUIRED | SL 5#28 | late cases go to MDs each time |
| `takeover.operations` | one object of DigitalVetri defaults: approval validity 1 day (5.072), payment cut-off 14:00 (5.083), lender confirmation before the runner sets out (5.084), back-date 1 day with OH (5.139), re-appraisal within 4 working hours (5.116), different appraiser where possible (5.117), MD repeat every 6 h (5.109), every hour every day (5.110), lender delay: MDs after 4 h, lawyer's letter after 3 days (5.100), age groups 6 h / 24 h / 3 days (5.113) | DV default | DV ids listed | seeded |
| `takeover.lists` | switch reasons (5.142), drop reasons (5.143), extra fields recorded (5.141) | DV default | DV 5.141–5.143 | seeded, editable |
| `takeoverFunding.alerts` | OH after 4 h late, MDs after 24 h, repeat every 6 h | DV default | DV 5.159–5.161 | seeded |

Not settings (decided): KYC hard block (§1); lender's own verified account only; one open takeover per customer and full closure only at the other lender (DV 5.010, 5.015, built as rules from the DV defaults and editable later only through a contract change — §15 item 15).

## 8. Action items and alerts
`takeover.settingsMissing` · `takeover.receiptToConfirm` · `takeover.lenderToApprove` · `lenderAccounts.toVerify` · `takeover.lenderPayoutToPrepare` / `ToCheck` (3a payout items reused where they exist) · `takeover.confirmWithLender` (DV 5.084) · `takeover.collectionDue` (runner) · `takeover.collectionMismatch` (OH; plus Stage 4 `custody.lotFrozen`) · `takeover.reappraisalDue` · `takeover.conversionDue` · `takeover.conversionToConfirm` · `takeover.shortfall` · `takeover.transferFailed` · `takeover.lenderDelay` · `takeover.moneyAtRiskOverdue` (one per level; closes on conversion) · `takeover.backOutDue` · `takeover.lossToDecide` · `takeover.recoveryHandOff` (until Stage 6) · `takeoverFunding.repaymentDue` · `takeoverFunding.repaymentLate` (per level) · `takeoverFunding.handOverReady` · `takeover.openingToConfirm` · `bankAccounts.unavailable` (info to Accounts).

## 9. Worker jobs (cadences are operational)
`takeover-money-at-risk-watch` `5 * * * *` (ageing, escalation, lender delay, approval expiry) · `takeover-funding-watch` `10 * * * *` (expected repayment, late alarms). Idempotent per (record, level); `skipLocked`; one failing case never stops the run; a fixed `now` in tests.

## 10. Documents
Generated through the `document_jobs` outbox from MD-approved templates in the customer's language (Tamil or English): **takeover undertaking** (customer), **authority letter to the lender**, **acknowledgement of payment** (DV 5.090), **funded-takeover agreement** and **new-lender commitment / three-party letter** (DV 5.156). Wording is written by DigitalVetri and checked by the MD with the lawyer (PO); until an MD approves a template (FINAL), that document cannot be generated and the step that needs it waits with a plain message. Uploaded: lender receipts, closure slips (originals kept in MMGC's loan file, DV 5.049), payment proofs. All filed under Customer 360 → Documents → Takeover (PDF §8.3).

## 11. Reports and dashboard
- **Takeover intelligence** (PDF §11.6; DV 5.141, 5.145, 5.175): views by lender, branch, month and staff; enquiry-to-takeover %; average rate difference (lender rate vs MMGC scheme rate); takeover-to-loan %; lenders' loan per gram; reasons for switching; new lenders customers move to and how fast each repays. Visible to MDs and OH (DV 5.146). Starts fresh; past takeovers only if MMGC sends a sheet (DV 5.147). Excel export (audited).
- **Money-at-risk tile and list** (PDF §5.1, §7.2): total, count, age groups, level reached; every figure opens the cases behind it.
- `openMoneyAtRisk(db, asOf)` — the read Stage 7's treasury view and cash forecast use.

## 12. Gate — "money at risk cannot close without the gold secured"
1. Service **and** DB tests over every path: loan, sale, part loan + part sale, funding repaid, funding converted to a loan; a close attempt with any jewel still owned by the takeover or a receivable left is refused (as the app user).
2. KYC hard block at raise, prepare and check; unverified KYC → no lender payout (service + DB).
3. Hourly ageing and escalation with a fake clock: each level once, repeats, unset setting → no escalation + MD item.
4. Two-person rules (lender payout, lender account, conversion, opening) refused for one person in service and DB; an unavailable bank account is never used (picker, service, trigger).
5. Collection mismatch beyond `takeover.collectionTolerance` always freezes in the same transaction (both signs, boundaries).
6. Ledger: every journey balanced; TAKEOVER_RECEIVABLE per takeover returns to 0 at close; worked examples for fee, gap-days interest, lender charges and funding charge (arithmetic in comments).
7. The 3-party journey E2E at 6 viewports with axe (no serious / critical violations); typecheck, lint, full tests, web build, GitHub CI green.

## 13. Out of scope / later stages
- **Stage 7:** the real funding check (cheapest source, cost, reserves, earmark, hard block at approval), treasury view of open takeover money, takeover costs in profit per loan (DV 7.290), "lenders MMGC loses customers to" from closing reasons (DV 7.319).
- **Stage 6:** recovery of a takeover loss (`openRecoveryCaseFromTakeover`), the management dashboard hosting the money-at-risk tile.
- **Stage 8:** deceased-borrower process, opening balances with the CA, daily close.
- **Stage 9:** staff incentives for takeovers (S5-Q5).
- **Stage 10:** "Ask MMGC-360" questions about takeovers, AI photo match.
- **Stage 11:** WhatsApp Cloud API messages; SMS alerts to MDs (DV 5.114 — in-app + `wa.me` until then).
- Not built: distance check "lender within 25 km" (DV 5.006) — §15 item 10.

## 14. Depends on MMGC's answers
| Question | What it may change | Built as (answer = configuration) |
|---|---|---|
| **S5-Q1** May MMGC sell the gold if the customer backs out after payment? | Whether a back-out can end in a sale, and after how many days | `takeover.backOut` (sale after N days **or** COURT_ORDER_ONLY) |
| **S5-Q2** Takeover papers (undertaking, authority letter, funded-takeover agreement, new-lender agreements) | Which documents exist and their wording | Template kinds + `documents.checklists` entries; DigitalVetri writes the wording if MMGC has none; MD approves |
| **S5-Q3** Is takeover funding allowed under MMGC's licence? | Whether funded takeovers exist at all | `takeoverFunding.enabled` (off until the lawyer confirms) |
| **S5-Q4** Lenders, sample receipts, takeovers not yet finished | Starting data | Lender master entry screens; opening takeovers (§4.10); sample receipts tune the AI reader (S10-Q1) |
| **S5-Q5** Staff incentive for takeovers | Incentive data | Raiser and completer recorded per takeover; `takeover.referralCommission`; rules in Stage 9 |
| S3-Q16 Same gold rate for buying as for loans? | The rate a sale conversion uses | 3b purchase rate rule (sale conversion reuses it) |
| S8-Q5 GST on fees | GST on the takeover fee and the funding charge | `takeover.fee.gstBps`, `takeoverFunding.charge.gstBps` |
| S10-Q1 Sample lender receipts | AI reader accuracy | No design change |
| GEN-Q1 Excel files | Import of past takeovers for intelligence | Optional import; otherwise starts fresh (DV 5.147) |

## 15. Decided overnight — for the PO to check
1. KYC before payout stays a hard block with no override (28 Nov decision) even though SL 5#5 lists softer options — not built as a setting.
2. `takeoverFunding.enabled` added as a REQUIRED on/off switch so funded takeovers wait until the lawyer confirms (S5-Q3).
3. Stage 5's funding check only **shows** account balances (DV 5.068); the PDF's "never approves money it cannot fund" block arrives with Stage 7 (`funding.checkScope`). DV 5.067 (approve now, pay later) is not built.
4. DD removed from SL 5#15's options (PO: no DD, no cheques); `takeover.paymentModes` = BANK / UPI / CASH.
5. Lender payouts go only to the lender's own verified account — built as a fixed rule (SL 5#15 "suggested"), not an option.
6. `takeover.overpayTolerance`: the lower of the ₹ and % limits applies.
7. The collection weight check uses `takeover.collectionTolerance` (reference = receipt weight), not the custody tolerance; beyond it the lot freezes (kernel); accepting the difference is a TAKEOVER_EXCEPTION (OH / MD by ₹); unfreezing stays Stage 4's OH + MD.
8. After an approved loss the money-at-risk record becomes IN_RECOVERY: it never counts as closed, hourly repeats stop, MDs get a monthly list.
9. `sla.hours.takeoverOpen` (Stage 1 assumed 48 h) retired in favour of REQUIRED `takeover.escalation`.
10. DV 5.006 (lender within 25 km, else OH approval) not built — no address distance data.
11. Lender account numbers stored encrypted, last 4 shown, like customer bank accounts.
12. `takeover.gapDaysInterest` option "loan dated from the payment day" needs a disbursal dated before booking; if the 3a/3b guards refuse it, contracts reports the exact change (risk in the plan).
13. Opening takeovers: Accounts record, OH confirms (`takeover.opening.*`).
14. Request types TAKEOVER, TAKEOVER_FUNDING, TAKEOVER_EXCEPTION, TAKEOVER_LOSS, TAKEOVER_PAYMENT_CORRECTION seeded with placeholder chains; their amount limits are REQUIRED settings.
15. DV 5.007–5.010, 5.015, 5.029 (several lenders per case, customer picks loans, full closure only, one open takeover per customer, duplicate lender loan blocked) built as fixed rules, not settings.
16. One `lenders` table for both old lenders and new lenders (flags `is_source`, `is_new_lender`).
17. Permission role lists in §6 are proposals.
18. DV 5.114 (alerts by WhatsApp / SMS to MDs' phones) → in-app items + `wa.me` until Stage 11.
19. Several lender payouts per takeover request: `payouts` unique key widened with the lender line; the request completes at approval and lender payouts run per line.
20. Referral partner commission computed per `takeover.referralCommission`; paying it is Stage 8 / 9.
