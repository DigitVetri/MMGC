# Stage 7 — Funding, treasury & profitability — Design

- **Date:** 28 Nov 2026 (first draft) · **Rewritten:** 3 Dec 2026 (overnight) · **Status:** draft 3 Dec 2026 (overnight) — for PO review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (§5 stage 7)
- **Execution plan:** `.superpowers/sdd/stage7/s7-plan.md`
- **Depends on:** Stage 3a (workflow, payouts, ledger, gold rates), Stage 3b (closing / part release raise `closing.pledgeReleaseNeeded`; release gate refuses a PLEDGED_OUT lot; top-up and renewal lists), Stage 4 (gold lots, custody kernel, reserved INSTITUTION / PLEDGE_* / PLEDGED_OUT), Stage 5 (`money_at_risk` + `openMoneyAtRisk`, `fundingSnapshot`, takeover intelligence), Stage 6 (`ltv.bands`, `loan_revaluations` + `latestRevaluation`, collection history, the stress-test hook).

## 0. Sources and precedence

1. **The proposal PDF** (`.superpowers/sdd/proposal.txt`) — §2.1, §3, §7.4 (closing raises the pledge release), §7.6, §7.7, §9.1 (stress test: effect on bank pledges), §9.3 (bank legs of the custody chain), §9.5, §11.1–§11.6, §13.1 (bank interest accrual; two-person payments; adjustments), §13.3 (TDS on investor interest), §16.3, §17 (regulation note), §20.1 (funding mix and rates). It wins over everything except product-owner decisions.
2. **Product-owner decisions:** `docs/decisions-2026-11-28-later-stages.md` (28 Nov: pledge rate = institution rate card + per-pledge override with a reason; investor TDS per investor, set by Accounts on the CA's advice; win-back opt-in at registration, changeable on Customer 360; staff cost option; MD-set expected-loss table), the 2–3 Dec decisions (one company; no cheques; one MD changes settings alone, live at once; no Account Aggregator; customer and investor papers in Tamil or English, wording by DigitalVetri, the MD approves; AI only suggests), `docs/client-questions/source/v7/po-answers.json` (v6 stage7 item 7: **IPM member and investor-agent fee type and rate per person** — an MD setting), the LTV 5-band decision (1 Dec).
3. **Settings build list** (`docs/client-questions/source/v4/settings-list.json`, stage7 items + 6#34): each item is a **REQUIRED** MD setting with **no default**; every listed option is built. Per-company wording (AP / GRC / MAX) is read as one company; 7#6 (cross-company funds) is dropped.
4. **DigitalVetri internal defaults** (`docs/client-questions/source/v3/defaults/stage7.json`): seeded and editable in Settings, labelled "DigitalVetri default — change in Settings" and cited "DV 7.xxx". A DV value that moves money or lets money out is **not** seeded: it becomes REQUIRED and the DV value is shown as the suggested option only.
5. Anything in none of these: an MMGC money / business rule is a **REQUIRED** MD setting (listed in §15); an engineering choice takes the safest, simplest option.

Every setting in §7 is labelled **REQUIRED** or **DV default (id)**.

## 1. Decisions

| Topic | Decision | Source |
|---|---|---|
| Pledge interest rate | Institution rate card (per institution branch) is the default; a pledge may override it with a written reason (audited). | 28 Nov decision, DV 7.049 |
| Investor TDS | Rule per investor, set by Accounts on the CA's advice; the rates, sections and thresholds are REQUIRED settings (`tds.investor`). Certificates and returns are Stage 8. | 28 Nov decision, settings 7#30, PDF §13.3 |
| Win-back opt-in | Uses Stage 2's `customers.marketing_opt_in*` (captured at registration, changeable on Customer 360, dated, with source). No message is ever prepared for a customer who has not opted in. | 28 Nov decision, PDF §11.6 |
| Staff time in profit per loan | REQUIRED choice `profit.staffCost`: per-hour cost by role × recorded workflow step times, **or** a flat cost per loan type. No method is preselected. | 28 Nov decision |
| Expected loss | REQUIRED MD-set table `profit.expectedLossTable` (risk band × repayment record → yearly %). DV 7.288 is offered as a "start from these values" button; nothing is saved until the MD saves. | 28 Nov decision |
| Funding check | Replaces 3a `noFundingCheck` and Stage 5's show-only `fundingSnapshot`. **Hard block at approval**: an approver cannot approve money that is not available today (PDF §11.2 "MMGC never approves money it cannot fund"; parent spec §7.1). DV 7.257 ("approve, hold the payment") is **not** built because it contradicts the PDF — listed for the PO in §15. | PDF §11.2 |
| Institutions | One `custody_locations` row of kind INSTITUTION per institution **branch** (Stage 4 reserved the kind), so gold position (PDF §9.5 "each bank or NBFC") and custody legs reuse Stage 4. | Engineering, Stage 4 contract §10 item 20 |
| Approvals without a customer | Workflow is widened: `requests.subject_type` (CUSTOMER, INVESTOR, PLEDGE, IPM_MEMBER, INSTITUTION) + `subject_id`; `customer_id` may be null only for non-CUSTOMER subjects. One approval engine for every money decision. | Engineering (frame item 9) |
| Optimiser | Recommends only (PDF §7.6, §11.1). A person proposes the pledge or release; normal approval follows. | PDF §15 "AI never … moves money" by analogy; PO 3 Dec "a person confirms everything" |
| Limits and concentration | A new pledge that would break a limit or concentration rule is **refused** (hard block); the MD changes the limit itself if needed. A rule exceeded without a new pledge (closings, gold fall) raises an alert and a release recommendation. | DV 7.076, 7.077 |
| Regulated activities | Re-pledging through individuals and taking investor money are regulated (PDF §17): the system enforces only what MMGC's advisors set. Pledging and investments are **off** until an MD records the advisor-backed settings (`pledging.enabled`, `investors.eligibility`). | PDF §17, S7-Q1, S7-Q3 |
| Payment modes | Cash, UPI and bank transfer only; no cheques, no DD. Investor and pledge money also obey `funding.cashAllowed` (REQUIRED, 7#29) and the cash hard block. | PO 2 Dec |
| One company | One MMGC company. AP, GRC, MAX are concerns (brands) for reports only; no inter-company transfers. | PO 2 Dec |

## 2. Scope (PDF section by section)

### 2.1 IPM model (PDF §2.1, §7.6, §17)
"MMGC … raises funds by pledging customers' gold with banks, NBFCs and pawn brokers through IPM members." An **IPM member** is the person in whose name gold is pledged. Each member has KYC (PAN, Aadhaar, bank proof, photo, the contact who takes over — DV 7.168-style, settings S7-Q5), a written agreement (document type IPM_AGREEMENT, S7-Q5), limits (total outstanding, per institution, concentration share — 7#13), an active / stopped flag (stop at once: OH or any MD, DV 7.040), a fee type and rate per person (PO, 7#10), and a ledger account of kind `IPM` per member bank account (§13.1 "every IPM account"). Re-check of KYC and agreement every 12 months (DV 7.042). Members also customers or investors are shown on all records (DV 7.021). Who may become a member and who approves adding one or changing limits: chain `IPM_MEMBER_CHANGE`, limits REQUIRED (7#8). A Banker who is a member never approves their own pledges (7#8; service + DB).

### 2.2 Institutions and rate cards (PDF §7.6, §11.1 "each bank pledge", settings 7#12, 6#34)
Institution (bank / RBI-registered NBFC / licensed pawn broker — types allowed per REQUIRED `pledging.allowedInstitutionTypes`, S7-Q1) with branches; each branch is a `custody_locations` INSTITUTION row. Rate card per branch, versioned: valuation method (₹ per gram by purity, or loan as % of gold value), min / max per pledge, per-person cap, tenures, interest rate and method, penal %, other charges, part release yes/no, early-release charge, latest pledge / release time, jewels refused (7#12). Margin rule per institution: loan % limit, days to top up, what they do if not met (6#34). Preferred / avoid flag (DV 7.047). Rate card changes: Banker proposes, an MD approves (DV 7.053). Stop new pledges with an institution: OH or any MD (DV 7.048). Same-town rule (DV 7.045) and estimate at 70 % of MMGC valuation when the institution's valuation is unknown (DV 7.055).

### 2.3 Pledges (PDF §7.6, §9.3, §13.1, §16.3)
"When MMGC needs funds, the system recommends which packets to pledge, with which IPM member and institution, within each member's limit and at the lowest cost. It tracks every pledge's due date and the interest MMGC owes."
- **Propose** (Banker, DV 7.093): lots (whole customer lots only, DV 7.087; one MMGC branch's gold per pledge, DV 7.085; up to 10 customers per pledge, DV 7.086 — subject to S4-Q3), member, institution branch, amount, rate (card or override + reason), tenure. Own stock (purchased gold) may be pledged and is preferred (DV 7.083). The proposal checks exclusions (7#14), consent (S7-Q2), cap vs customer dues (7#3), member limits, concentration (7#13) — any breach refuses.
- **Approve:** request type PLEDGE through the widened workflow; chain amount limits REQUIRED (7#15); funding check not applied (pledges raise money). Approval lapses after 3 days unexecuted (DV 7.096).
- **Deliver:** Stage 4 hand-overs purpose PLEDGE_DELIVERY: locker → carrier (STAFF) → institution (INSTITUTION location), weighed and photographed; a mismatch freezes. Carrier roles REQUIRED (7#16). Lots become PLEDGED_OUT through a PLEDGE_OUT lot change in the kernel.
- **Receipt:** institution receipt photographed (mandatory, DV 7.103), AI-read with confidence (PDF §15 "bank pledge receipts"), confirmed by the Banker then Accounts (DV 7.105); recorded: pledge no., date, amount, rate, due date, gross / net weight, items, institution valuation, charges deducted, name pledged in (DV 7.104). Institution weight vs MMGC weight beyond the custody tolerance → OH alert (DV 7.106). Refused jewels return to the locker; a smaller amount within 5 % is accepted, larger gaps need an MD (DV 7.100–7.102).
- **Money in:** route REQUIRED (`pledging.moneyRoute`, S7-Q6): member account then MMGC the same day / MMGC bank / cash (cash only if `funding.cashAllowed`). Accounts confirms from the bank statement (DV 7.107). Ledger posting per REQUIRED `pledging.accounting` (S7-Q4: loan from the member, or loan from the institution under the member's name).
- **Numbering:** IPL- + running number (DV 7.110; PDF example "IPL-0044"). Late recording within 3 days with OH approval (DV 7.111). Corrections: Banker proposes, an MD approves (DV 7.112).

### 2.4 Pledge interest, due dates, renewals, institution margin calls (PDF §7.6, §13.1 "Bank interest accrual … accrues daily, so the true cost of funds is always known", §3 "due-date tracking")
- Daily accrual of interest MMGC owes per pledge, by the rate card's method (pure domain function with worked examples), posted to INTEREST_PAYABLE / INTEREST_EXPENSE.
- Due-date reminders: Banker 15, OH 7, MDs 3 days before (DV 7.125); holiday → the working day before (DV 7.126). The Banker marks release or renew 15 days before (DV 7.127). Overdue pledge → MDs daily from day 1 (DV 7.131). Interest due → payment prepared for two-person approval (DV 7.120).
- Renewal = same pledge, new due date (DV 7.128); amount changes need full pledge approval (DV 7.130); more on an open pledge = same approval as new (DV 7.064).
- Auction / demand notice from an institution: member forwards a photo the same day; recorded; MDs alerted (DV 7.132). Institution margin call: an MD chooses from options with costs (DV 7.134), internal deadline 3 days or the institution's if shorter (DV 7.135).
- Monthly IPM member statement on WhatsApp (wa.me) and a signed monthly confirmation (DV 7.037, 7.039).

### 2.5 Releases (PDF §7.4 closing, §7.6, §11.1)
- Started by the Banker, or **automatically** for a customer closing or part release (PDF §7.4 "if the gold is pledged with a bank, raises and links the release automatically"): Stage 7 turns 3b's `closing.pledgeReleaseNeeded` item into a PLEDGE_RELEASE request linked to the closing request (DV 7.136). Customer must pay first (REQUIRED, 7#18), return within N working days (REQUIRED, 7#18), late-return compensation and early-release charge bearer REQUIRED (7#19).
- Approval: chain PLEDGE_RELEASE; a release for a customer closing needs only the closing approval (7#15 option, REQUIRED).
- Payment: Accounts prepares, another person checks; the paying account is suggested from idle money, Accounts confirms (DV 7.139).
- Collect: Stage 4 PLEDGE_COLLECTION leg (institution → carrier → locker, always back to the locker first, DV 7.142), weighed and photographed; mismatch freezes; missing / damaged jewel → written complaint, OH and MDs alerted, closing waits (DV 7.145). Release slip photographed (DV 7.144). Lot change PLEDGE_RETURN.
- Several customers in one pledge and one closes: release only that customer's gold where allowed, else release all and re-pledge the rest (DV 7.153). A customer's closing always goes ahead of "most expensive first" (DV 7.152).
- 3b's release gate keeps refusing a PLEDGED_OUT lot until the PLEDGE_RETURN; nothing in 3b changes except the item becomes a request.

### 2.6 Pledge optimiser (PDF §7.6, §11.1 "Pledge optimiser")
Pure function, property-tested, **recommendations only**:
- **Raise:** for a shortfall (asked by the Banker or an MD, a forecast shortfall, or a funding check that finds money short — DV 7.080), choose lots, member and institution within every limit, concentration and exclusion, ranked by DV 7.088 (lowest total cost; leave out loans likely to close soon; fewest pledges and trips; spread; low-LTV first from `latestRevaluation`), cost = interest + institution charges over the expected need (DV 7.089), raise the shortfall + 10 % (DV 7.090), tenure matched to the forecast (DV 7.091), best plan + 2 alternatives with cost (DV 7.092). A drafted plan goes to the Banker (DV 7.259).
- **Release / move:** most expensive first, measured as the saving after early-release charges (DV 7.160); minimum ₹5,000 a month saving (DV 7.161); move to a cheaper institution as a suggestion (DV 7.162); refreshed every morning (DV 7.164); dismiss with a reason, lost saving reported monthly (DV 7.165). Shown to Banker, OH, MDs (DV 7.163).
- **Never breaches a limit** (property test). If no plan fits, it says which rule blocks.

### 2.7 Investors and investments (PDF §2.1, §7.7, §13.3, §17)
"Money from investors is recorded by two people. Payout schedules are generated automatically, payouts are prepared for approval, statements go to investors on WhatsApp, and maturities are flagged well in advance."
- **Investor:** kinds allowed REQUIRED (`investors.eligibility`, S7-Q3: who may invest and in what form — individual, joint, HUF, firm, trust, NRI); KYC PAN + Aadhaar + bank proof + photo + nominee (DV 7.168), Compliance verifies (DV 7.169); nominees REQUIRED count (S7-Q11); bank account change needs proof and Investment + Accounts (DV 7.175); payout holds on death, expired KYC, unverified bank, dispute, attachment order (DV 7.216); investor agent with commission per person (PO, 7#10).
- **Investment:** product / rate card REQUIRED (7#20), interest method REQUIRED (7#21), start and part periods REQUIRED (7#22), payout frequencies and payout day REQUIRED (7#23), amounts / tenures / lock-in / caps REQUIRED (7#24), early and part withdrawal REQUIRED (7#25), maturity default and post-maturity interest REQUIRED (7#26), loan against investment REQUIRED (S7-Q8). Each top-up of money is a new investment (DV 7.196).
- **Two-person recording:** Investment records; Accounts matches it to the bank statement line before any receipt or interest (DV 7.205; PDF "recorded by two people"); recorder ≠ confirmer (service + DB). The date money reached the bank counts (DV 7.209). A reversed / failed receipt cancels the investment from the start by two people (DV 7.207, read as a failed transfer — no cheques).
- **Approvals:** chain INVESTMENT_IN / INVESTMENT_WITHDRAWAL / INVESTOR_PAYOUT_RUN / INVESTMENT_CORRECTION with REQUIRED amount limits (7#28).
- **Payout schedule** generated at confirmation; holiday → previous working day (DV 7.188); monthly payout run prepared for approval (PDF), then a two-person payout per investor (purpose INVESTOR_PAYOUT, beneficiary INVESTOR, `investor_bank_accounts`); TDS deducted per `tds.investor` (REQUIRED, decision 28 Nov) with Form 15G/15H handling (S7-Q10); rounding to the rupee only if the MD chooses it in 7#21.
- **Statements:** payout advice with each payout + quarterly statement (DV 7.232), WhatsApp (wa.me) and e-mail (DV 7.233), only with recorded consent (DV 7.234); yearly interest + TDS summary each April (DV 7.236).
- **Maturities:** flagged 30 and 7 days ahead to Investment, Accounts, MDs (DV 7.201); investor asked 30 days ahead (DV 7.202); renewal = new agreement and receipt (DV 7.200).
- **Death of an investor:** REQUIRED `investments.onDeath` (S7-Q11).
- Opening investments: entered or imported with the interest start rule REQUIRED (`investments.openingInterestFrom`, S7-Q9) and this year's interest and TDS so far (DV 7.359); Investment + Accounts check, an MD signs off (DV 7.360).

### 2.8 Daily treasury view (PDF §11.1)
- "Where the money is: cash in hand, every company bank account, every IPM account, and money paid out in open takeovers" — per branch cash (DV 7.243), each bank, each IPM account, `openMoneyAtRisk` (Stage 5); one company, with a concern split for reports only (DV 7.242 read as one company).
- "What each rupee costs: every funding source with its rate — investors, each bank pledge, MMGC's own funds" — investors' weighted rate, each open pledge's effective rate, own capital at REQUIRED `funding.ownCapital` (7#36), unused overdraft not counted (DV 7.254).
- **Idle-money alert:** idle cash above the reserves (REQUIRED `funding.reserves`, 7#37) of ₹5,00,000 for 1 day (DV 7.245), member accounts count (DV 7.246), daily cost = idle amount × the most expensive open source's rate (DV 7.247), checked at 11:00 and at day end (DV 7.248), to MDs, OH, Banker (DV 7.249), with a concrete recommendation and its monthly saving in the PDF's form ("₹12 lakh idle — release pledge IPL-0044 at 11 % to save about ₹11,000 a month"), also suggesting paying down an overdraft; returning investor money early only as an MD decision (DV 7.250).
- MDs' daily treasury summary at 09:00 (DV 7.332).

### 2.9 Funding check before every approval (PDF §11.2)
"When a takeover or a large loan reaches approval, the approver sees whether the money is available today, from which source, and at what cost. MMGC never approves money it cannot fund, and always uses the cheapest source." "When funds are short, the system works out the cheapest way to raise them before the approver is asked to decide."
- Scope REQUIRED `funding.checkScope` (7#38): takeovers and funded takeovers always (PDF), gold loans / top-ups / purchases / EMI loans above MD-set amounts; restrictions on sources (e.g. no investor money for takeovers) and priority when short (investor payouts first / MD chooses).
- Available today = cash and bank above the reserves + IPM balances + unused investor money − approved unpaid payouts − earmarks (DV 7.254). A branch cash payout may draw a transfer from another branch or the bank, shown as a source (DV 7.255). Source order: idle money, own funds, cheapest new pledge (DV 7.256).
- At approval: shown on the approval summary; **approve is refused** when not available (hard block, no override). When short, the cheapest raise plan is drafted for the Banker (DV 7.259) and the approver sees it.
- Checked again when Accounts prepares the payment (DV 7.252); below the scope amount the payment still is blocked if money is not there (DV 7.253).
- On approval the amount is earmarked for 24 hours (DV 7.260).
- Replaces 3a's `noFundingCheck` in `preparePayout` and Stage 5's show-only snapshot (same screen slot).

### 2.10 Cash forecast (PDF §11.3)
30, 60 and 90 days: pays (investor payouts, pledge dues and interest, maturities, running costs — a monthly figure Accounts enters, ₹0 until entered, DV 7.268) vs receives (interest at MMGC's measured collection rate over 6 months, MD may override — DV 7.262, 7.263; closings from past behaviour — DV 7.264; takeover recoveries from Stage 5 `openMoneyAtRisk` expected dates). No new loans (DV 7.265). Pledges due as marked by the Banker, else released (DV 7.266); investor maturities as the investor said, else repaid (DV 7.267). Any shortfall within 30 days → MDs, OH, Banker (DV 7.269). Assumptions changed by MDs only (DV 7.270).

### 2.11 Investor balance view (PDF §11.4)
12 months, month by month: interest receivable from loans vs interest payable to investors (plus pledge interest as a separate line, DV 7.272), maturities on both sides (loan maturities as expected closings, DV 7.271), and the gap; alert on any month where payable exceeds receivable (DV 7.273).

### 2.12 Profit on every loan (PDF §11.5)
"Interest and fees earned − cost of the funds actually used for this loan − staff time spent on it − expected loss, based on loan-to-value and repayment history = profit contribution", "rolled up by scheme, concern, loan size, staff member and month".
- Interest and fees: accrued (DV 7.277), interest + processing fee + penal + other charges without GST (DV 7.278), less approved waivers (DV 7.279).
- Cost of funds: the actual source used at payout (DV 7.274), shared by each source's rate × share (DV 7.275), moving to the average cost of funds once that source is gone (DV 7.276). Sources come from the funding check's recorded source at payout; loans paid before Stage 7 use the average cost of funds.
- Staff time: REQUIRED `profit.staffCost` (decision 28 Nov) — PER_HOUR (cost by role, hours per month 208 DV 7.282, × recorded workflow step times — every recorded step, DV 7.281) or FLAT per loan type (values entered by Accounts).
- Expected loss: REQUIRED `profit.expectedLossTable` — risk band (Stage 6 `ltv.bands`, DV 7.285) × repayment group (on time / 1–30 / 31–60 / 61–90 / over 90 days late, DV 7.286), yearly % of outstanding charged monthly (DV 7.287); an actual loss replaces it (DV 7.289). Takeover costs count on takeover loans (DV 7.290). No overheads spread (DV 7.291). Idle cost is a separate treasury cost (DV 7.292).
- Recalculated nightly (DV 7.295), whole life + month by month (DV 7.296), imported loans from go-live only (DV 7.297), negative contributions listed monthly for MDs (DV 7.298); staff = who raised the request (DV 7.293); loan-size groups (DV 7.294). Seen by MDs and OH (DV 7.299).

### 2.13 More business from existing customers (PDF §11.6)
- **Top-up alerts** and **renewal offers**: Stage 3b lists (`/loans/top-up-eligible`, `/loans/renewals-due`) — reused, not rebuilt; Stage 7 adds only the profit and funding columns.
- **Win-back** "only to customers who opted in": past customers (closed within 24 months, DV 7.308), never after auction / loss, Compliance flag or a do-not-contact complaint (DV 7.309), when a new scheme has a lower rate or the gold rate is up 10 % since they closed (DV 7.310), at most 2 offer messages a month per customer (DV 7.312), staff review the list first (DV 7.313), wa.me in the customer's language with an MD-approved template; results recorded per staff member (DV 7.314).
- **Takeover intelligence:** Stage 5's report (lenders customers switch from, rates, amounts) plus **"lenders MMGC loses customers to"**: a closing reason (moving to another lender — which, at what rate) captured at closing (DV 7.319) through a new slot in 3b's closing screen.
- **Scheme simulator:** "test a new scheme or rate change on the existing loan book before launching it, to see its effect on income and risk" — MDs and OH (DV 7.321); changeable: rate, rate per gram, max loan %, tenure, penal rate, minimum days, processing fee, gold price ±% (DV 7.322); by concern / branch / scheme (DV 7.323); new loans only and existing moving at renewal (DV 7.324); leavers % and newcomers % entered per run, 0 % until entered (DV 7.325, 7.326); 12 months month by month (DV 7.327); shows income, LTV bands, expected loss, cost of funds needed, customers affected, profit after cost of funds (DV 7.328); a run can become a draft scheme for normal approval (DV 7.329). Uses the 3b engine and Stage 6 bands; never writes to live loans.

### 2.14 Stress test pledge effect (PDF §9.1)
Stage 6's "What if gold falls" slider shows "the effect on bank pledges": Stage 7 implements `pledgeStressEffect(db, fallBps)` — per open pledge, the institution's margin rule (6#34) applied to the fallen value: pledges that would breach, top-up needed per institution, total.

### 2.15 Gold position (PDF §9.5)
Stage 4's position shows "each bank or NBFC" once INSTITUTION rows exist; lots PLEDGED_OUT count under their institution location. No new position code.

## 3. Data model (Stage 7 contracts; provisional migrations 0034 DDL / 0035 guards / 0036 integration reserved)

**Workflow widening:** `requests.subject_type` enum (CUSTOMER default for every existing row, INVESTOR, PLEDGE, IPM_MEMBER, INSTITUTION), `requests.subject_id uuid`; `customer_id` nullable with CHECK `subject_type = 'CUSTOMER' ⇔ customer_id IS NOT NULL`. New request types: PLEDGE, PLEDGE_RENEWAL, PLEDGE_RELEASE, PLEDGE_CORRECTION, IPM_MEMBER_CHANGE, INSTITUTION_CHANGE (rate card), INVESTMENT_IN, INVESTMENT_WITHDRAWAL, INVESTOR_PAYOUT_RUN, INVESTMENT_CORRECTION, INVESTOR_BANK_CHANGE. Placeholder chains; amount limits read from REQUIRED settings.

**Custody:** widen the `custody_locations` insert trigger to accept INSTITUTION rows (each linked 1–1 to `institution_branches`); `HANDOVER_LEGS` for PLEDGE_DELIVERY (LOCATION/STAFF → STAFF → INSTITUTION) and PLEDGE_COLLECTION (INSTITUTION → STAFF → LOCKER); Stage 7's release gate registered with `custodyReleaseGate` (a PLEDGE_DELIVERY of an approved pledge's lots; a PLEDGE_COLLECTION of an approved release); lot changes PLEDGE_OUT / PLEDGE_RETURN (reserved kinds) with a guard naming the pledge.

**Tables (new):**

| Table | Purpose / key guards |
|---|---|
| `ipm_members` | person, KYC document links, status ACTIVE / STOPPED (+ by / reason), limits (outstanding cap paise, per-institution caps jsonb), fee type + rate (PO), agreement document, review due date; never deleted |
| `ipm_member_accounts` | member bank account (vault, last 4 shown), ledger account (kind IPM), verified by two people |
| `institutions`, `institution_branches` | type (BANK / NBFC / PAWN_BROKER), name, branch, town, contact, status, preferred / avoid, `custody_location_id` UNIQUE |
| `institution_rate_cards` | versioned, append-only: valuation method, rates, min / max, tenures, interest method, penal, charges, part release, early-release charge, cut-off times, refused jewels, margin rule; proposed by, approved by (≠) |
| `pledges` | ref IPL-NNNN (counter `pledge.ref`), member, institution branch, status DRAFT → APPROVED → DELIVERING → ACTIVE → RELEASING → RELEASED / CANCELLED, amount, rate bps + source (CARD / OVERRIDE + reason), card version, tenure, due date, institution pledge no., receipt document, request ids, money route; status forward only (trigger); never deleted |
| `pledge_lots` | pledge, gold lot, customer loan (null for stock), weight at delivery, released at (set once); one active pledge per lot (partial unique) |
| `pledge_events` | append-only: RECEIPT_CONFIRMED, MONEY_IN, INTEREST_ACCRUED (daily, UNIQUE pledge+date), INTEREST_PAID, RENEWED, AMOUNT_CHANGED, MARGIN_CALL, NOTICE_RECEIVED, RELEASE_PAID, RETURNED, CORRECTION |
| `investors`, `investor_bank_accounts`, `investor_nominees`, `investor_agents` | KYC, consent to WhatsApp statements (dated), TDS profile (rate, section, 15G/15H validity), holds; bank accounts two-person verified |
| `investments` | ref, investor, product terms snapshot (rate, method, frequency, tenure, lock-in, maturity default), amount, money-in date, status RECORDED → CONFIRMED → MATURED / WITHDRAWN / CANCELLED; `recorded_by ≠ confirmed_by` (CHECK); terms frozen after confirm (trigger) |
| `investment_schedule_lines` | append-only, versioned per investment: due date, gross interest, TDS, net, principal |
| `investor_payouts` | run id, line, payout id (3a `payouts`, purpose INVESTOR_PAYOUT), TDS posted; one per schedule line |
| `funding_earmarks` | request, amount, source, expires at (24 h) |
| `funding_checks` | append-only result per approval / payment check: available, sources, cost, decision, shortfall plan id |
| `treasury_snapshots` | append-only daily view + idle-money results |
| `optimiser_runs`, `optimiser_recommendations` | inputs hash, plan(s), status OPEN / ACTED / DISMISSED (+ reason, lost saving) |
| `cash_forecasts`, `investor_balance_views` | append-only snapshots with the assumptions used |
| `loan_profit_snapshots` | nightly per loan per month: income, cost of funds, staff cost, expected loss, contribution, method versions |
| `loan_funding_sources` | per payout: source and share (written by the funding check at payout) |
| `scheme_simulations` | saved runs: inputs, results |
| `win_back_offers` | customer, reason, sent at, result |
| `loan_closing_reasons` | closing request, reason, other lender, rate (3b slot writes it) |

**Ledger (enums only grow):** account kinds PLEDGE_LOAN (liability, per pledge or per member per S7-Q4), INTEREST_PAYABLE, INTEREST_EXPENSE, INVESTOR_DEPOSIT (liability), TDS_PAYABLE, OWN_CAPITAL (equity); txn kinds PLEDGE_RECEIPT, PLEDGE_INTEREST, PLEDGE_RELEASE, INVESTMENT_RECEIPT, INVESTOR_INTEREST, INVESTOR_PAYOUT, INVESTMENT_REPAYMENT. One posting per (kind, source). Payout purposes PLEDGE_RELEASE, PLEDGE_INTEREST, INVESTMENT_REPAYMENT added; beneficiary type INSTITUTION; `payouts.beneficiary_investor_account_id` and `beneficiary_institution_account_id` with the `payouts_beneficiary` CHECK widened (same pattern as Stage 5's lender accounts).

## 4. Flows

1. **Raise funds:** shortfall (forecast / funding check / Banker) → optimiser plan + 2 alternatives → Banker proposes (changes need a reason, DV 7.095) → PLEDGE approval → PLEDGE_DELIVERY legs (weigh + photo; mismatch freezes) → receipt read + Banker confirm + Accounts confirm → MONEY_IN from the bank statement → ledger PLEDGE_RECEIPT → ACTIVE; accrual starts.
2. **Pledge life:** daily accrual → reminders 15 / 7 / 3 days → Banker marks renew / release → renewal (same pledge) or release; interest payment prepared → two-person payout.
3. **Customer closing with pledged gold:** 3b closing → `closing.pledgeReleaseNeeded` → Stage 7 PLEDGE_RELEASE request (linked) → payment (two-person) → PLEDGE_COLLECTION → locker → 3b hand-back. Customer pays first (7#18).
4. **Investment in:** Investment records (KYC verified, eligibility, product terms) → Accounts matches the bank line (≠ recorder) → INVESTMENT_IN approval if above the limit → CONFIRMED → schedule + receipt / certificate → ledger INVESTMENT_RECEIPT.
5. **Payout run:** monthly job prepares the run → INVESTOR_PAYOUT_RUN approval (one MD suggested, REQUIRED) → per-investor two-person payout with TDS → payout advice (wa.me / e-mail with consent).
6. **Maturity / withdrawal:** flagged 30 / 7 days → investor choice → repayment or renewal; unknown → maturity default (REQUIRED).
7. **Approval with funding check:** request reaches an approval step in scope → `fundingCheck` → available: approve allowed, earmark; short: approve refused, shortfall plan drafted, approver sees it.
8. **Nightly:** profit snapshots, forecast, investor balance view, optimiser refresh (morning), idle check (11:00 + day end).

## 5. Screens (nav section **Funding**; phone-first where the Banker or carrier works in the field)

`/funding` (treasury view: where the money is, cost of each source, idle money with the recommendation, tiles) · `/funding/check` (debug-free read of the last funding checks) · `/funding/forecast` (30 / 60 / 90 with assumptions) · `/funding/investor-balance` (12 months) · `/pledges` (list by status, due soon, overdue) · `/pledges/new` (from an optimiser plan or blank) · `/pledges/[id]` (lots, receipt, events, accrual explain, renew / release / pay interest) · `/pledges/optimiser` (raise plan, release / move recommendations, dismiss with reason) · `/ipm-members`, `/ipm-members/[id]` · `/institutions`, `/institutions/[id]` (branches, rate cards, margin rule) · `/investors`, `/investors/[id]` · `/investments/new`, `/investments/[id]` (schedule, payouts, statements) · `/investments/payout-runs`, `/investments/maturities` · `/profit` (roll-ups, drill-down to loans) · `/profit/loans/[id]` (explain every figure) · `/simulator` · `/offers/win-back` · `/reports/takeover-intelligence` (Stage 5 page + "lost to" tab) · Settings section **Funding** (one slot per track) · approval summaries per new request type with the funding-check panel · loan page slot "Profit" · closing screen slot "Why is the customer closing?" · dashboard tiles (Stage 6 `/dashboard`): money in each source, idle money, pledges due this week, maturities, forecast shortfall.

Every amount opens its explanation (PDF §5.3 "every number explained").

## 6. Permissions (role lists are proposals the controller confirms)

| Permission | Roles |
|---|---|
| `funding.view` (treasury, forecast, investor balance) | MD, OH, ACCOUNTS, BANKER (DV 7.336) |
| `funding.settings` | MD (one MD alone, PO 2 Dec; DV 7.337) |
| `ipm.view` / `ipm.manage` | BANKER, ACCOUNTS, OH, MD / BANKER (propose), MD (approve via chain) |
| `ipm.stop` | OH, MD (DV 7.040) |
| `institutions.manage` / `institutions.stop` | BANKER (propose), MD (approve) / OH, MD |
| `pledge.view` | BANKER, ACCOUNTS, OH, MD; LOCKER sees only lots to hand over (DV 7.334) |
| `pledge.propose`, `pledge.release.request`, `pledge.receipt.record` | BANKER |
| `pledge.receipt.confirm`, `pledge.money.confirm` | ACCOUNTS (≠ the Banker who recorded) |
| `optimiser.view` / `optimiser.dismiss` | BANKER, OH, MD |
| `investor.view` | INVESTMENT, ACCOUNTS, MD (DV 7.335) |
| `investment.record` | INVESTMENT |
| `investment.confirm` | ACCOUNTS (≠ recorder) |
| `investment.payoutRun.prepare` | INVESTMENT, ACCOUNTS |
| `profit.view`, `simulator.run` | MD, OH (DV 7.299, 7.321) |
| `offers.winBack` | MARKETING (DV 7.304), OH, MD |
| Approval steps | through chains (3a step permissions) |

Two-person rules (service + DB): investment recorder ≠ confirmer; pledge receipt recorder ≠ confirmer; payout preparer ≠ checker (3a); rate-card proposer ≠ approver; a member never approves a pledge in their name; raiser ≠ approver (workflow).

## 7. Settings

| Key | Shape | Kind | Source | While unset |
|---|---|---|---|---|
| `pledging.enabled` | `{ enabled, allowedInstitutionTypes: (BANK\|NBFC\|PAWN_BROKER)[] , advisorNote }` | REQUIRED | S7-Q1, PDF §17 | no pledge proposals; Settings item |
| `pledging.consentRule` | `{ newLoans: CLAUSE_IN_AGREEMENT\|SEPARATE_CONSENT, olderLoans: COVERED\|SEPARATE_CONSENT_NEEDED\|NEVER_PLEDGE }` | REQUIRED | S7-Q2 | no customer lot is pledgeable |
| `pledging.capVsCustomerDues` | `{ mode: NEVER_MORE_THAN_OWED\|PERCENT_OF_OWED\|NO_CAP, percentBps? }` | REQUIRED | 7#3 | proposals refused |
| `pledging.concentration` | `{ perInstitutionBps?, perMemberBps?, byType: {...}?, customerGoldOutBps?, perBranchOutBps?, noLimit: boolean }` | REQUIRED | 7#13 | proposals refused |
| `pledging.exclusions` | ticks a–i with their numbers | REQUIRED | 7#14 | proposals refused |
| `pledging.approvalLimits` | pledge / renewal / release limits, closing-release rule, amount-difference tolerance | REQUIRED | 7#15 | PLEDGE chains refuse to start |
| `pledging.carriers` | `{ mode: RUNNER_ALONE\|RUNNER_PLUS_MEMBER\|TWO_STAFF, backInLockerBy }` | REQUIRED | 7#16 | deliveries refused |
| `pledging.moneyRoute` | `{ into: MEMBER_THEN_MMGC_SAME_DAY\|MMGC_BANK\|CASH, memberAccountDedicated, statements, paidFrom }` | REQUIRED | S7-Q6 | MONEY_IN refused |
| `pledging.accounting` | `{ borrowedAs: LOAN_FROM_MEMBER\|LOAN_FROM_INSTITUTION, gstInputCredit, tdsOnInterest: {section, rateBps}\|null }` | REQUIRED (CA) | S7-Q4 | no pledge posting (pledge stays DELIVERING) |
| `pledging.closingReturn` | `{ workingDays, customerPaysFirst: ALWAYS\|SELECTED, lateCompensation, earlyReleaseChargeBorneBy }` | REQUIRED | 7#18, 7#19 | auto-release requests wait; item |
| `ipm.fees` | per member / agent: `{ type: NONE\|MONTHLY_FIXED\|PERCENT_PA_OF_PLEDGED\|ONCE_PERCENT\|PERCENT_PA, rate }` + TDS | REQUIRED per person (PO) | 7#10, PO v6 item 7 | no fee accrues; item |
| `ipm.approvals` | add / raise / cut limit rules | REQUIRED | 7#8 | member changes refused |
| `investors.eligibility` | allowed kinds + advice attached | REQUIRED | S7-Q3, PDF §17 | no investment can be recorded |
| `investments.rateCard` | rate card, premiums, fixed for tenure | REQUIRED | 7#20 | refused |
| `investments.interestMethod` | monthly flat / per day 365; at-maturity simple or compounding; rounding | REQUIRED | 7#21 | schedules not generated |
| `investments.periods` | start day, first and last part period | REQUIRED | 7#22 | schedules not generated |
| `investments.payoutFrequencies` | frequencies, payout day, change mid-tenure | REQUIRED | 7#23 | refused |
| `investments.amounts` | min / max, tenures, lock-in, total cap, per investor cap | REQUIRED | 7#24 | refused |
| `investments.earlyWithdrawal` | rules incl. notice, part, reduced rate / charge | REQUIRED | 7#25 | withdrawals refused |
| `investments.loanAgainst` | `{ allowed, maxBps? }` | REQUIRED | S7-Q8 | not offered |
| `investments.maturityDefault` | REPAY \| RENEW \| HOLD_AND_ALERT + post-maturity interest | REQUIRED | 7#26 | matured investments held, MD item |
| `investments.approvalLimits` | new, early / part withdrawal, payout run, correction | REQUIRED | 7#28 | chains refuse to start |
| `investments.onDeath` | interest rule + documents + nominee count | REQUIRED | S7-Q11 | payouts held on a reported death (DV 7.216) |
| `investments.openingInterestFrom` | SHEET_PAID_UP_TO \| START_DATE | REQUIRED | S7-Q9 | opening investments refused |
| `investments.signer` | one MD / both / named | REQUIRED | S7-Q12 | documents print "unsigned draft" and are not sent |
| `tds.investor` | section, rates by kind, thresholds, counted per investor / per investment, deducted at payout / on credit, no-PAN rule, 15G/15H | REQUIRED (CA) | 7#30, S7-Q10, decision 28 Nov | payouts refused |
| `funding.cashAllowed` | investor / pledge cash allowed within the legal limit | REQUIRED (CA) | 7#29 | cash refused for these purposes |
| `funding.reserves` | cash per branch, bank floor | REQUIRED | 7#37 | funding check refuses with "reserves not set" (fails closed) |
| `funding.checkScope` | per request type amount thresholds, source restrictions, priority | REQUIRED | 7#38 | takeovers still checked (PDF); others not until set; item |
| `funding.ownCapital` | amount + cost % | REQUIRED | 7#36 | own funds shown without a cost ("not set") |
| `funding.idle` | threshold ₹5,00,000, days 1, check times, member accounts count, rate basis | DV default 7.245–7.249 | — | — |
| `funding.availability` | definition ticks, source order, earmark hours | DV default 7.254–7.256, 7.260 | — | — |
| `forecast.assumptions` | collection rate (measured / override), months 6, running cost ₹0, alert window 30 days | DV default 7.262–7.270 | — | — |
| `pledging.reminders` | 15 / 7 / 3 days, holiday rule, overdue daily | DV default 7.125–7.131 | — | — |
| `optimiser.rules` | ranking, buffer 10 %, plans 3, min saving ₹5,000, refresh, institution estimate 70 % | DV default 7.088–7.092, 7.055, 7.160–7.165 | — | — |
| `investments.notices` | maturity flags 30 / 7, investor ask 30, statement quarterly, April summary | DV default 7.201, 7.202, 7.232, 7.236 | — | — |
| `profit.staffCost` | `{ method: PER_HOUR\|FLAT_PER_LOAN_TYPE, hourlyByRole?, flatByLoanType?, hoursPerMonth }` | REQUIRED | decision 28 Nov | staff cost shown as "not set"; contribution flagged incomplete |
| `profit.expectedLossTable` | band × repayment group → yearly bps | REQUIRED (preset button DV 7.288) | decision 28 Nov | expected loss "not set"; contribution flagged incomplete |
| `profit.rules` | income basis, waivers reduce, size groups, staff attribution, imported from go-live | DV default 7.277–7.297 | — | — |
| `offers.winBack` | past-customer window 24 months, exclusions, favourable terms, 2 a month, review first | DV default 7.308–7.313 | — | — |

The Settings page groups these under **Funding**; every REQUIRED key raises `funding.settingsMissing` (one item per key, closes when saved). One MD saves alone; the change is live at once and audited (PO 2 Dec).

## 8. Action items and alerts

`funding.settingsMissing` · `funding.shortfall` (forecast or check) · `funding.idleMoney` · `funding.dailySummary` · `pledge.proposalToApprove` (via workflow) · `pledge.receiptToConfirm` · `pledge.moneyToConfirm` · `pledge.dueSoon` · `pledge.overdue` (daily to MDs) · `pledge.interestDue` · `pledge.weightDifference` · `pledge.noticeReceived` · `pledge.marginCall` · `pledge.releaseRequested` (from closing) · `pledge.goldNotBack` (not in the locker by the set time) · `pledge.concentrationExceeded` · `pledge.limitNearlyUsed` (80 %, DV 7.078) · `optimiser.recommendation` · `ipm.reviewDue` · `ipm.statementToConfirm` · `investment.toConfirm` · `investment.maturity` · `investment.payoutRunDue` · `investment.payoutHeld` · `investorBalance.gap` · `profit.negativeLoans` (monthly) · `winBack.listReady`. Channels: app for all; MDs also get WhatsApp (wa.me prepared) for overdue pledges and shortfalls (DV 7.331).

## 9. Worker jobs (IST; cadences are operational)

`pledge-accrual` 00:30 daily · `pledge-due-watch` 07:00 · `funding-idle-check` 11:00 and 19:30 · `treasury-snapshot` 08:45 · `funding-daily-summary` 09:00 · `optimiser-refresh` 07:30 · `cash-forecast` 02:00 · `investor-balance-view` 02:15 · `investment-schedule-watch` 06:00 (payout run due, maturities, holds) · `loan-profit-nightly` 03:00 · `funding-earmark-expire` every 15 min · `win-back-list` 1st of month 06:30.

## 10. Documents (wording by DigitalVetri, Tamil and English versions, the MD approves; printed "DRAFT wording" until approved)

Investment receipt / certificate · investment agreement (lawyer's or DV's, S7-Q12) · payout advice · quarterly investor statement · yearly interest + TDS summary (not the statutory certificate — Stage 8) · withdrawal form · nominee form · maturity letter · IPM member agreement (S7-Q5) · monthly IPM member statement / confirmation · pledge record and release record (internal PDFs with lots, weights, photos) · institution complaint letter (missing / damaged jewel, Legal approves wording, DV 7.145). All generated through the `document_jobs` outbox.

## 11. Reports and dashboard tiles

Funding reports (DV 7.333): pledges by institution / member / status / due; accrued vs paid pledge interest; concentration; optimiser savings taken and lost; investors and investments; payouts and TDS this year; maturities; idle-money cost by month; cash forecast; investor balance view; profit per loan with roll-ups by scheme, concern, loan size, staff member and month; negative-contribution loans; win-back results; takeover intelligence (switch-from, Stage 5) and lost-to. Excel export for each (audited). Tiles on Stage 6's `/dashboard`.

## 12. Gate — "cost of funds equals a manual calculation"

1. Worked examples (arithmetic in comments) for: daily pledge accrual under each rate-card method; investor interest under every `investments.interestMethod` option and part-period option; TDS under each `tds.investor` option incl. 15G/15H and threshold crossing; cost of funds per loan (single source, two sources by share, source gone → average); expected loss; idle-money cost and the saving in the PDF's sentence. Each equals a hand calculation to the paisa.
2. Optimiser property tests: no plan ever breaches a member limit, institution limit, concentration rule, exclusion or consent rule; release recommendations never pick a lot whose customer closing is pending ahead of the rule; the plan raises at least the shortfall when any feasible plan exists.
3. Funding check: approve refused when unavailable (service and a DB check on the approval row), at every request type in scope; earmarks prevent double use under concurrency (two approvals at once on separate connections, one wins).
4. Two-person: investment recorder ≠ confirmer, receipt recorder ≠ confirmer, payout preparer ≠ checker — service and DB, as the app user.
5. Custody: every pledged lot left the locker by a PLEDGE_DELIVERY leg and came back by PLEDGE_COLLECTION; `custodyConsistencyViolations` returns no rows; a mismatch freezes.
6. Ledger balanced; one posting per source; the treasury view equals the ledger balances.
7. Typecheck, lint, all tests, web build, CI green on the integration branch; E2E journey at 6 viewports with axe (no serious / critical).

## 13. Out of scope / later stages

TDS certificates (Form 16A), TDS returns, GST invoices and the Tally export (Stage 8); bank-statement import and matching (Stage 8 — Stage 7 uses Accounts' manual match screens); the daily close's IPM account check (Stage 8 reads Stage 7 balances); AI reading of pledge receipts beyond the Stage 2 reader hook (Stage 10 improves it); morning brief and Ask MMGC-360 (Stage 10); WhatsApp Cloud API statements and Razorpay (Stage 11); investor portal (no customer or investor login — parent spec §9); incentives for staff or agents in payroll (Stage 9 reads Stage 7's commission figures).

## 14. Depends on MMGC's answers

| Question | What may change | Built as |
|---|---|---|
| S7-Q1 re-pledge allowed, which lenders | whether pledging runs at all; institution types | `pledging.enabled` (off until set) |
| S7-Q2 customer consent, older loans | which lots are pledgeable | `pledging.consentRule` + consent document type `PLEDGE_CONSENT` |
| S7-Q3 who may invest, kinds | investor kinds offered | `investors.eligibility` (no investments until set) |
| S7-Q4 accounting and tax of pledges (CA) | ledger account for the borrowed money, GST input, TDS on NBFC interest | `pledging.accounting` (posting waits) |
| S7-Q5 IPM agreement, papers | member checklist and agreement template | document checklist `IPM_MEMBER` + template |
| S7-Q6 where pledge money comes in / is paid from | money-in and payment route | `pledging.moneyRoute` |
| S7-Q7 open / closed pledges, registers | opening data | opening pledges screen (B) + Excel template; S4-Q5 for counts |
| S7-Q8 loan against investment | an extra withdrawal path | `investments.loanAgainst` |
| S7-Q9 interest from which date for running investments | opening schedules | `investments.openingInterestFrom` |
| S7-Q10 TDS per investor / investment, 15G/15H | TDS calculation | `tds.investor` |
| S7-Q11 investor death | interest stop rule, documents, nominees | `investments.onDeath` |
| S7-Q12 investor papers, signer | templates, signer | templates + `investments.signer` |
| S7-Q13 investor records | opening data | opening investments import (D) |
| S7-Q14 bank accounts, cash places, IPM balances, loans taken | accounts master, opening balances, overdraft as a source | accounts entered in Settings (PO: MMGC enters lists); overdraft rate per account; opening balances with Stage 8 |
| S4-Q3 bank rounding, several customers per bank packet | pledge composition | `optimiser.rules.maxCustomersPerPledge` (DV 7.086) + receipt weight comparison |
| S4-Q5 gold pledged with banks now, own stock | opening pledges and stock | opening pledges (B) |
| S8-Q8 cash rules (CA) | investor / pledge cash | `funding.cashAllowed`, `cash.limits` |
| S10-Q1 sample pledge receipts and release slips | AI reader accuracy | test fixtures only |

No answer requires a schema change: each lands in a setting, a template or an opening-data screen.

## 15. Decided overnight — for the PO to check

1. Funding check is a hard block at approval (PDF §11.2); DV 7.257 "approve and hold the payment" is not built — `funding.checkScope`.
2. Takeovers are always funding-checked even before `funding.checkScope` is saved (the PDF names them); other types only once set — `funding.checkScope`.
3. Pledging and investments stay off until the MD records the advisor-backed settings — `pledging.enabled`, `investors.eligibility`.
4. Reserves unset → the funding check fails closed (nothing counts as available) — `funding.reserves`.
5. Institutions are custody locations, one per institution branch — engineering (no setting).
6. Workflow widened with `subject_type` / `subject_id` for investor, pledge, IPM and institution approvals — engineering.
7. IPM member and investor-agent fee is per person with type and rate; no fee until set — `ipm.fees`.
8. Expected-loss table and staff-cost method are required; DV 7.288 values are only a preset button — `profit.expectedLossTable`, `profit.staffCost`.
9. Cost of MMGC's own capital is required for profit figures — `funding.ownCapital`.
10. Pledge accounting waits for the CA's choice; a pledge with money in but no setting stays DELIVERING — `pledging.accounting`.
11. Investor and pledge cash refused until the CA sets it — `funding.cashAllowed`.
12. Customer closing with pledged gold: pay first / return days / delay compensation required — `pledging.closingReturn`.
13. Investment documents print "unsigned draft" until a signer is set — `investments.signer`.
14. DV 7.207 "cheque bounces" read as "transfer fails or is reversed" (no cheques) — `investments` cancellation flow.
15. Loans paid before Stage 7 carry the average cost of funds (their source was never recorded) — `profit.rules`.
16. Closing reason captured in 3b's closing screen through a Stage 7 slot (needed for "lost to" lenders) — DV 7.319.
