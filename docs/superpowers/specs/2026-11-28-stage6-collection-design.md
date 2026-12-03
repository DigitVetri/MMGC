# Stage 6 — Collection engine & live gold value — Design

- **Date:** 28 Nov 2026 · **Rewritten:** 3 Dec 2026 (overnight) · **Status:** draft 3 Dec 2026 (overnight) — for PO review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (stage 6 in §5)
- **Primary source:** proposal PDF §3 (automation levels), §5.1 (management dashboard), §7.4 (interest reminders and
  links), §7.8 (non-gold reminders and overdue tracking), §8.4 (relationship tools), §9.1 (live gold value), §10.1–§10.2
  (collection engine), §12.1 (UPI interest posting — Stage 11), §13.3 (complaints, deceased borrower), §15 (voice to
  case, risk signals — Stage 10), §16.2–§16.3 (planning estimates, profit levers), §17 (regulation note).
- **Depends on:** Stage 2 (customers, phones, preferred language, complaints, Customer 360, marketing opt-in), Stage 3a
  (gold rates, interest engine, workflow + escalation ladder, ledger, LTV helpers `computeLtvBps`), Stage 3b (servicing
  engine `loanDues` / `servicingDues`, payment posting, `payments.upiVpa`, top-up eligible and renewals-due lists, EMI
  dues), Stage 4 (gold lots, custody hand-overs, gold position card), Stage 5 (money-at-risk tile, takeover-loss hand-off).
  Stage 7 fills two hooks (pledge stress effect, pledged-lot release for recovery).

## 0. Sources and precedence

1. The PDF governs. Nothing comes from the client's videos or the Collections Desk demo (product owner, 1 Dec 2026:
   video items F1/F3/F4 removed; "Stage 6 = PDF only", no "parity with the demo").
2. Product-owner decisions (overnight-2026-12-03 §3; `docs/client-questions/source/v7/po-answers.json`;
   `docs/decisions-2026-11-28-later-stages.md`): one MMGC company (AP, GRC, MAX are brands/concerns), payments cash / UPI /
   bank transfer only (no cheques), one MD changes settings alone and it is live at once, customer papers and messages in
   Tamil or English per customer (DigitalVetri writes the wording, an MD approves it), AI only suggests, UPI through
   Razorpay at Stage 11, LTV risk bands replaced on 1 Dec (5 bands, MD setting), notice signer and letterhead an MD
   setting (po-answers v6.stage6 "4").
3. The settings build list (`docs/client-questions/source/v4/settings-list.json`, sheet stage6): each item is a
   **REQUIRED** MD setting with **no default**; every listed option is built.
4. DigitalVetri internal defaults (`docs/client-questions/source/v3/defaults/stage6.json`): seeded, editable in
   Settings, labelled "DigitalVetri default — change in Settings", cited as **DV 6.xxx**. A DV default that moves money or
   lets money out is not seeded; it becomes REQUIRED with the DV value shown as "suggested".
5. Anything else: an MMGC money/business rule is a REQUIRED setting (logged in §15); an engineering choice takes the
   safest simple option (logged in §15).

## 1. Decisions

| Topic | Decision | Source |
|---|---|---|
| Risk bands | `ltv.bands` becomes **REQUIRED**: 3 or 4 ascending limits (4 or 5 bands). Presets offered, none preselected: the PO's five bands (<90 · 90–100 · 100–105 · 105–110 · 110+) and the PDF's four (Safe · 85 · 90 · 95). Replaces the Stage 1 3-limit default. While unset: LTV is computed and shown, no band, no band task, MD item. | PO 1 Dec; settings-list 6#2; PDF §9.1 |
| "Owed" in LTV | REQUIRED `risk.ltvBasis` (principal + interest + penal / principal only / also unpaid charges; optional selling deduction %). | settings-list 6#1 |
| Per loan or per customer | REQUIRED `risk.ltvScope` (EACH_LOAN / CUSTOMER_TOTAL). Both figures are computed and stored; the setting decides which drives bands, tasks and margin calls. | S6-Q1, S3-Q14 |
| Reminders | PDF §10.1 step 2 fixes "three days before and on the due date", exact amount, UPI payment link. Built as stated. Repeats after the due date and stop rules are DV defaults. | PDF §10.1; DV 6.044–6.046 |
| Sending | Until Stage 11: a daily "to send" queue; staff tap → `wa.me` opens with the message filled in → marked sent. | parent spec §1 |
| UPI | `upi://pay?pa=<payments.upiVpa>&pn=MMGC&am=<amount>&tn=<loan no>&tr=<reminder ref>` link and QR; payments are posted by staff with the UTR (3b). Razorpay auto-posting is Stage 11. | PDF §10.1 steps 3–4; PO (Razorpay) |
| Wording | Every customer message and notice uses a template in the customer's language (Tamil or English, separate templates). DigitalVetri writes it; it is usable only after an MD approves it. `whatsapp.templates.reminder` (Stage 1 default wording) is retired. | PO 2–3 Dec |
| Collector screen | Queue tabs (broken promises · promised today · due · overdue · upcoming · done today) are a **screen layout** (engineering choice), not an MMGC rule. The 28 Nov "reuse the demo's layout" decision is withdrawn (PO 1 Dec: PDF only). | PDF §10.1 step 5 |
| Voice typing | Dropped from Stage 6. The 28 Nov spec had en-IN/ta-IN browser voice typing from the demo; the PDF's "voice to case" is an AI helper (§15) built in Stage 10. | PO 1 Dec; PDF §15 |
| Money from the log dialog | Never. "Paid" hands over to 3b payment posting. | parent spec §7.1 |
| Waivers | Only through an approved request; posted as an engine WAIVER event (the 3b engine refuses WAIVER on gold loans today — Stage 6 contracts part 2 adds it). | PDF §10.2 |
| Gold sale in recovery | Only after MD approval (PDF §10.1 step 8); the lawyer-set steps are REQUIRED settings. | PDF §10.1; settings-list 6#8–6#24 |
| Gold rate feed | PDF §9.1 "the system proposes today's gold rate" and §18 "gold rate feed" name no provider. Staff keep proposing the rate (3a) and an MD approves; a feed is out of scope until the PO picks one. | decided overnight |

## 2. Scope (PDF section by section)

### 2.1 §9.1 Live gold value
- **Daily rate**: unchanged 3a flow (proposed, MD approves, versioned). New: if no rate is approved by the DV time
  (DV 6.009: 10 am), yesterday's rate stays and MDs get an item.
- **Daily revaluation**: the moment a rate is approved (outbox row written by 3a `decideGoldRate` in its transaction) and
  every night (DV 6.011), every live gold loan is revalued. Value = Σ net mg per purity × approved rate per gram for that
  purity (3a `approvedGoldRatesOn` + `valueGold`); net weight = the appraisal at booking (DV 6.004); imported loans use
  the GOLD MASTERSHEET weights; a loan with no weight shows "value unknown" and is listed for correction (DV 6.005). Owed
  per `risk.ltvBasis` from the 3b dues provider. LTV per loan and per customer; band per `ltv.bands`.
- **Risk bands**: a move into a higher band creates a collection task (every move up, DV 6.016) for the collector (dept
  head copied for the top two bands, DV 6.017), at once (DV 6.018); a move down closes the open band task (DV 6.019);
  the top band alerts the OH and MDs (PDF); repeats every 3 days with no action logged (DV 6.021); a morning list of
  band changes to MDs and OH (DV 6.022). A second rate the same day revalues again (DV 6.010). Imported loans: margin
  calls on sheet weights after OH review (DV 6.006).
- **Stress test**: MD dashboard slider 5 / 10 / 15 % (PDF) plus any typed % (DV 6.025): loans that would breach (enter
  the margin-call trigger, DV 6.023), margin needed to bring each back to the cure level (DV 6.024), and the effect on bank
  pledges through the Stage 7 hook `pledgeStressEffect` ("Bank pledges — comes with Stage 7" until then). MDs and OH
  only (DV 6.026).
- **Gold rises**: customers whose gold supports a larger loan are listed — this is 3b's top-up eligible list
  (`listTopUpEligible`, one way per case), filtered by DV 6.028–6.034 (₹5,000 minimum, no overdue in 6 months,
  exclusions, once per 30 days, staff call or wa.me). Stage 6 adds only the "since the last rate" filter and the link
  from the dashboard.

### 2.2 §10.1 Collection cycle (8 steps)
1. **Interest accrues daily** with minimum days, grace and penal — the 3a/3b engine, unchanged. Stage 6 only reads
   `loanDues`; no second calculation.
2. **Reminders** three days before and on the due date (PDF) with the exact amount: everything needed to bring the loan up
   to date with its break-up (DV 6.049, 6.050), worked out to the due date (DV 6.048). After the due date: every 7 days
   (DV 6.045) until 90 days overdue (DV 6.046). Maturity reminders 15 and 3 days before (DV 6.047; 3b's renewals-due list
   is the source). Sundays/holidays move to the working day before (DV 6.052) using the MD-entered holiday list. One
   combined message per customer per day (DV 6.056), main number only (DV 6.054), customer's language (PO), signed with
   the collector's and MMGC's names (DV 6.068), allowed fields (DV 6.070 — never gold weight). Stop list: deceased,
   dispute under review, court case, in recovery (DV 6.066); open promise pauses overdue reminders until the promised
   date (DV 6.065); a customer may opt out of WhatsApp reminders (DV 6.057). EMI loans use the same schedule (DV 6.061).
3. **UPI link on every reminder and a per-loan UPI QR on the receipt** — the receipt QR is 3b; Stage 6 adds the link
   in reminders (`upi://pay`, amount = the reminder amount, `tn` = loan number). Unset `payments.upiVpa` → reminders go
   without a link, with a warning on the queue.
4. **Payments post themselves** — Stage 11 (gateway). Until then staff post through 3b with the UTR.
5. **Collector's list each morning** (by DV 6.092: 8 am), sorted by risk — amount, days overdue, LTV (PDF) with weights
   DV 6.094 (34/33/33; non-gold: amount + days, DV 6.095). One-tap call (`tel:`), WhatsApp (`wa.me`) and outcome logging.
   A loan joins 1 day after the due date after grace (DV 6.038, 6.093); no minimum amount (DV 6.041); EMI 3 days after the
   EMI date (DV 6.042); 40 cases a day, extra to the pool (DV 6.096); contact every 7 days (DV 6.097); home visit after 3
   unanswered calls or 30 days (DV 6.098); uncontacted cases move to the top of tomorrow's list and are flagged to the
   dept head (DV 6.105).
6. **Promises tracked**: date (+ time; no time = branch closing time, DV 6.121), amount ≥ interest due (DV 6.124), at most
   7 days ahead (DV 6.120); kept only when the full amount is paid across the promised loans by any mode (DV 6.123,
   6.125, 6.126); broken 2 h after the promised time (DV 6.122); never edited — a new promise is recorded (DV 6.127);
   3 promises a month → dept head (DV 6.128); broken: dept head after 2, OH after 3 (DV 6.129); follow-up within 24 h
   (DV 6.130); morning reminder on the promised day (DV 6.064).
7. **Margin calls**: loans crossing the trigger (REQUIRED `marginCall.trigger`, settings-list 6#3) get a notice asking for
   a part payment or more gold (PDF; closing also accepted, DV 6.133); the amount needed brings LTV back below the cure
   level (REQUIRED, 6#3), shown in ₹ and grams of 916 gold (DV 6.134); deadline and extension REQUIRED (6#4); OH approves
   each notice at first (DV 6.136); auto-closes if the loan returns below the cure level before the deadline (DV 6.141);
   extra gold is appraised like any jewel and added to the same loan's lot, OH approves (DV 6.146, 6.147).
8. **Recovery**: a documented process — notices, valuation, MD approval, sale of the gold, surplus returned — "on the
   timeline set by MMGC's legal advisors" (PDF). Every step, count, gap and rule is REQUIRED (§7) — the feature refuses to
   open a recovery case until the process is configured.

### 2.3 §10.2 No interest leakage
- Minimum-day and penal interest: always the engine (no manual entry exists).
- **Waivers**: request with reason (reasons DV 6.199) by collector / counter / dept head (DV 6.193) → approval chain by
  amount (REQUIRED 6#23) within caps (REQUIRED 6#22) → posted together with the customer's payment (DV 6.200) as an
  engine WAIVER event + ledger WAIVER posting; unused approval lapses after 7 days (DV 6.201); reversed with its payment
  (DV 6.202); shown as its own line on the receipt (DV 6.203); **monthly waiver report** to MDs and OH split by approver,
  collector and reason (PDF + DV 6.206). Collectors never promise a waiver before approval (6#23 note).
- **Overdue by age** 0–30, 31–60, 61–90, over 90 days (PDF), each month's unpaid amount in its own bucket (DV 6.208),
  filters (DV 6.209), visibility (DV 6.210).
- **Collector results**: collected against due, promises kept, average days to collect (PDF) + follow-ups logged and loans
  brought up to date (DV 6.211); definitions DV 6.212–6.217; waivers shown separately (DV 6.207); own figures for the
  collector, all for managers (DV 6.221). Targets REQUIRED (6#26); incentive money is Stage 9.

### 2.4 §7.4 / §7.8 / §8.4 / §11.6 relationship pieces
Interest reminders and links (§7.4) and non-gold reminders + overdue tracking (§7.8) are §2.2 step 2 and step 5 for EMI
loans. §8.4 "WhatsApp receipts, reminders, statements and payment links" — reminders here; receipts 3b; statements Stage 7
(investors) / later. "Top-ups when gold rises, renewals at maturity" — 3b lists, surfaced in §2.1 and §2.2. Complaints
(§8.4, §13.3) exist since Stage 2; Stage 6 raises them for disputes (DV 6.104).

### 2.5 §5.1 Management dashboard
A `/dashboard` page for MDs and OH (land there per parent spec §6): loan book (outstanding by concern and type), gold
held (Stage 4 `GoldPositionCard` slot), money at risk (Stage 5 tile slot), interest due (due today and overdue side by
side, DV 6.043), loans in each risk band, cases that are stuck (workflow steps past their deadline). Every number opens
the cases behind it. The stress-test slider lives here.

### 2.6 §3 automation levels and §16.2
Reminders, revaluation and due-date tracking are "fully automatic" (§3): the worker builds them; only the `wa.me` tap is
manual until Stage 11. §16.2 "collection list and reminders: 2 hours → 15-minute review" is the target of the queue design.

## 3. Data model (new; `packages/db/src/schema/collection.ts`)

| Table | Purpose | Key guards |
|---|---|---|
| `loan_revaluations` | append-only: loan, customer, gold rate version ids, trigger (RATE_APPROVED / NIGHTLY / MANUAL), value paise, value_known, owed paise + basis snapshot, ltv bps (loan), customer ltv bps, band index (null when bands unset) + bands snapshot, previous band, scope used | `forbid_mutation`; UNIQUE (loan, rate set key, trigger day) for idempotency; owed/value ≥ 0 |
| `risk_band_tasks` | open/closed band task per loan (or customer per scope), band, raised_at, closed_at + reason (MOVED_DOWN / ACTION_LOGGED / LOAN_CLOSED) | one open per subject (partial unique); set-once close |
| `collection_assignments` | append-only history of collector per customer (all loans of a customer together, DV 6.090): customer, collector staff (null = pool), from, by, reason | `forbid_mutation`; current = latest |
| `collection_daily_lists` + `collection_list_items` | the morning list per collector per business date: customer, loans, risk score parts, rank, reason (DUE / OVERDUE / BAND / PROMISE / BROKEN / CALL_BACK / CARRIED), done flag | UNIQUE (collector, date, customer); items written only by the build job; done set by a follow-up |
| `follow_ups` | append-only call/visit log: customer, loan ids, channel (CALL / WHATSAPP / VISIT / COUNTER), outcome (from `collection.outcomes`), note, next follow-up at, geo (visit, DV 6.106), device time, offline flag, staff | `forbid_mutation`; note required for the DV 6.102 outcomes (service + CHECK by outcome code list snapshot); same business date only (DV 6.108) |
| `promises` | customer, loan ids, promised amount paise, due at (IST timestamptz), follow_up id, status OPEN / KEPT / BROKEN / SUPERSEDED, settled_at, paid paise at settle | status forward only; amount > 0; due ≤ made + 7 days per setting (service) |
| `reminders` | the to-send queue: customer, loans, kind (BEFORE_DUE / ON_DUE / OVERDUE_REPEAT / MATURITY / PROMISE_DAY / MARGIN_CALL), business date, amount paise + break-up jsonb (engine figures), template version id, language, UPI link, status QUEUED / SENT / SKIPPED (+ reason) / CARRIED, sent_by/at | UNIQUE (customer, kind, business date); amount set once |
| `message_templates` (+ `message_template_versions`) | DigitalVetri-written wording per kind × language; versions append-only; status DRAFT / APPROVED (approved_by MD, at) | only an MD approves (DB); a version never changes after approval; a reminder names an APPROVED version |
| `holidays` | date, name, branch (null = all), created_by | UNIQUE (date, branch) |
| `margin_calls` | ref `MC000001`, loan (or customer per scope), trigger revaluation, required payment paise, required extra gold mg (916), cure ltv, deadline, extensions, status RAISED / NOTICE_APPROVED / NOTICE_SENT / MET / CLOSED_RECOVERED_VALUE / LAPSED / TO_RECOVERY, outcome | one open per subject; deadline moves only by an extension row |
| `margin_call_extensions` | append-only: call, days, reason, by (role per setting) | `forbid_mutation` |
| `recovery_cases` | ref `REC000001`, loan, trigger (setting option), confirmed_by, process snapshot (the configured steps at opening), current step, status OPEN / PAUSED / SOLD / SETTLED / CLOSED / WRITTEN_OFF, pause reason/until, source (DIRECT / TAKEOVER_LOSS from Stage 5) | one open per loan; process snapshot set once |
| `recovery_steps` | append-only per case: step kind (FINAL_CALL / NOTICE_n / VALUATION / MD_APPROVAL / PUBLIC_NOTICE / SALE / SURPLUS_RETURN / SHORTFALL / CLOSE), done_at, by, document ids, delivery proof ids, due_at for the next step | `forbid_mutation`; order = the snapshot's order (trigger) |
| `recovery_valuations` | case, valuer(s) (appraiser + independent per setting), value paise, reserve paise | two valuers distinct when required |
| `recovery_sales` | case, method (AUCTION / BEST_OF_OFFERS per setting), buyer (name, ID document), bids jsonb, jewels sold, price paise, advance + balance received, witness staff, proceeds application jsonb (per `recovery.proceedsOrder`), surplus paise, shortfall paise, MD approval request id | sale only with its COMPLETED RECOVERY_SALE request (trigger); staff and relatives never buyers (declaration flag) |
| `waivers` | via workflow request WAIVER (request data: loan, items + amounts, reason code, note); posted event id, payment id, lapses_at | posted once, only with the COMPLETED request and in the payment's transaction |
| `collection_targets` | collector, month, target paise or % of due (per setting) | UNIQUE (collector, month) |

**Enum additions (append only):** `loan_event_kind` — none (WAIVER exists; engine support added in contracts part 2);
`ledger_txn_kind` + RECOVERY_SALE, WRITE_OFF, SETTLEMENT; `account_kind` + RECOVERY_RECEIVABLE (recovery costs charged)
if `recovery.chargeableCosts` allows any; `document_type` + MARGIN_CALL_NOTICE, RECOVERY_NOTICE, POSTAL_PROOF,
VALUATION_REPORT, SALE_RECORD, BUYER_ID; `template_kind` + REMINDER kinds, MARGIN_CALL_NOTICE, RECOVERY_NOTICE_n,
SALE_INTIMATION; custody `handover_purpose` + RECOVERY_SALE (leg STAFF → EXTERNAL buyer, ends RELEASED; needs a party
kind for a buyer — contracts adds `EXTERNAL_PARTY`); request types WAIVER, RECOVERY_SALE, RECOVERY_PAUSE, WRITE_OFF,
SETTLEMENT, MARGIN_CALL_EXTENSION (if the setting routes it to a chain).

## 4. Flows

1. **Rate approved → revaluation.** `decideGoldRate` APPROVE writes `revaluation_outbox` (same transaction) → job
   `revaluation-run` (every 2 min) revalues all live gold loans in batches (`skipLocked`), writes `loan_revaluations`,
   opens/closes band tasks, raises top-band alerts, opens margin calls per trigger. Nightly run at 01:30 IST (owed changes
   daily). Idempotent per (loan, rate set, day, trigger).
2. **Morning list.** `collection-list-build` 06:30 IST (finished by DV 8 am): for each customer with something due, overdue,
   promised, broken, a band task or a call-back → score → assign to their collector (or pool) → cap 40 → ranks.
3. **Reminders.** `reminders-build` 06:00 IST: for every loan whose due date is today + 3 or today (after holiday shift),
   every overdue loan on its 7-day repeat (until 90 days), maturity at −15/−3, promise days → combine per customer →
   amount from `loanDues(asOf = due date)` → approved template in the customer's language → UPI link → QUEUED. Staff on the
   queue tap "Send" → `wa.me` opens → returns → SENT. Unsent at day end → CARRIED to the top of tomorrow, dept head count
   (DV 6.063).
4. **Call.** Collector taps Call/WhatsApp → on return the Log dialog opens → outcome → optional promise → next follow-up.
   "Paid" opens the 3b payment screen for the loans (never posts from the dialog). "Says paid earlier" → proof upload +
   `collection.paymentTrace` item to Accounts (24 h, DV 6.103), calls pause. "Disputes the amount" → Stage 2 complaint.
5. **Promise settle.** `promises-watch` every 10 min: due_at + `collection.promiseGraceHours` passed → sum payments on the
   promised loans since the promise → KEPT or BROKEN → BROKEN raises item + escalation counters.
6. **Field cash** (only if REQUIRED `collection.fieldCash` allows it): collector posts the 3b payment as CASH (limit per
   setting, `cash.limits` hard block still applies) → instant receipt → hand-in to Accounts the same day (DV 6.114–6.116)
   recorded as a cash hand-in row; not handed in by day end → OH item.
7. **Margin call.** Trigger → MC RAISED → OH approves the notice (DV 6.136) → notice PDF (outbox) + `wa.me` text → SENT →
   payment / extra gold (3a appraisal add-jewel on the same lot through the custody kernel) / closing → MET; deadline +
   extensions → LAPSED → recovery trigger if `recovery.triggers` includes "margin call missed".
8. **Recovery.** Trigger met → item to the confirmer (REQUIRED) → case OPEN with a snapshot of the configured process →
   each step recorded with documents and delivery proof (notices per `recovery.notices`, delivery per
   `recovery.noticeDelivery`) → valuation (per `recovery.valuation`) → RECOVERY_SALE request (MD approval per
   `recovery.approvals`) → if the lot is PLEDGED_OUT: Stage 7 `requestPledgeRelease` (hook) and wait → if frozen: refused
   (Stage 4 hard block) → sale recorded (method, bids, buyer, witnesses) → custody RECOVERY_SALE hand-over → ledger: sale
   proceeds applied per `recovery.proceedsOrder`, costs per `recovery.chargeableCosts` → surplus to CUSTOMER_PAYABLE then a
   two-person payout to the customer's own bank account within `recovery.surplus.days` → shortfall per
   `recovery.shortfall` (legal action / WRITE_OFF request / MD decides) → CLOSED. Pause (court, death, part payment) by
   RECOVERY_PAUSE per `recovery.approvals.pause`; deceased → Stage 8 deceased-borrower process (until Stage 8: pause +
   OH item). The customer may redeem until `recovery.redemptionUntil`.
9. **Waiver.** Request → chain by amount → approved (valid 7 days) → applied in the 3b payment transaction as a WAIVER
   event before the PAYMENT event → receipt line → monthly report.

## 5. Screens (phone-first for collectors; tables become cards below 640 px)

- `/collection` — collector home: today's list with tabs (broken promises · promised today · due · overdue · upcoming ·
  done today), grouped per customer, filters (loan type, band, months due, amount, staff for managers), search (POST),
  side panel → Customer 360, one-thumb Call / WhatsApp / Log; back keeps the place and highlights the opened row.
- Log dialog (sheet on phones): channel, outcome, loans in scope, promise (date chips, time chips, amount ≥ interest due
  shown), next follow-up, note (required for listed outcomes).
- `/collection/pool` and `/collection/assign` — managers: unassigned customers, move customers between collectors.
- `/collection/reminders` — the send queue: per customer the message preview in its language, amount with break-up, UPI
  link; Send (wa.me) / Skip with reason; warnings for missing UPI id or unapproved template.
- `/collection/templates` — MD: drafts and approved versions per kind × language; approve; preview with sample data.
- `/collection/holidays` — MD/OH: holiday list.
- `/collection/margin-calls`, `/collection/margin-calls/[id]` — list, approve notice, extension, outcome.
- `/collection/recovery`, `/collection/recovery/[id]` — case timeline of steps, documents, next due step, valuation, sale
  form, surplus/shortfall.
- `/collection/waivers`, waiver request form (from a loan page slot), approval summary slot.
- `/reports/overdue-ageing`, `/reports/waivers`, `/reports/collector-performance` — filters + Excel export (audited).
- `/dashboard` — §2.5 tiles + stress test slider; `/risk/bands` — loans per band with band-change list.
- Loan page slot `RiskSection` (LTV, band, last revaluation, margin call, recovery state); Customer 360 Overview gets
  "worst LTV" from the latest revaluation (PDF §8.2).
- Settings → Collection & risk section (one slot per track).

## 6. Permissions (role lists are proposals the controller confirms)

| Permission | Roles |
|---|---|
| `risk.view` (bands, revaluations) | MD, OH, COLLECTION, ACCOUNTS, COMPLIANCE |
| `risk.stressTest` | MD, OH |
| `dashboard.view` | MD, OH |
| `collection.view.own` | COLLECTION (own assigned customers, DV 6.089) |
| `collection.view.all` | MD, OH (department heads through dept-head flag + COLLECTION) |
| `collection.log` | COLLECTION, OPERATIONS, OH (note only for customers not on their list, DV 6.091) |
| `collection.assign` | OH, COLLECTION dept head (DV 6.088) |
| `reminders.send` | COLLECTION (DV 6.062) |
| `templates.manage` (draft) / `templates.approve` | IT_ADMIN, MD / MD |
| `holidays.manage` | MD, OH |
| `marginCall.manage` / `marginCall.approveNotice` | COLLECTION, OH / OH |
| `recovery.manage` / `recovery.confirm` | OH, COLLECTION / per `recovery.triggers.confirmer` (OH or MD) |
| `waiver.request` | COLLECTION, OPERATIONS, OH (DV 6.193) |
| chain steps (waiver, sale, pause, write-off, settlement) | step permissions as 3a (`approval.*`), roles from the chain |
| `collection.reports` | MD, OH (+ own figures for COLLECTION, DV 6.210, 6.221) |
| `collection.targets.manage` | MD |

## 7. Settings (Settings → Collection & risk)

REQUIRED = no default; the feature refuses or waits with a plain message and MDs get `collection.settingsMissing`.

| Key | Shape | Kind (source) | While unset |
|---|---|---|---|
| `ltv.bands` | `{ limitsBps: [3..4 ascending], labels }` | REQUIRED (6#2, PO 1 Dec) | LTV shown, no band, no task |
| `risk.ltvBasis` | `{ owed: P_I_PENAL \| PRINCIPAL_ONLY \| P_I_PENAL_CHARGES, sellingDeductionBps: int\|null }` | REQUIRED (6#1) | no revaluation written; item |
| `risk.ltvScope` | `EACH_LOAN \| CUSTOMER_TOTAL` | REQUIRED (S6-Q1, S3-Q14) | both shown; no band tasks / margin calls |
| `marginCall.trigger` | `{ at: TOP_BAND \| LTV_BPS, ltvBps?, cureTo: SAFE_BAND \| LTV_BPS, cureLtvBps? }` | REQUIRED (6#3) | no margin calls |
| `marginCall.deadline` | `{ days, extensionBy: OH \| MD, maxExtensionDays, partPaymentMovesDeadline: false }` | REQUIRED (6#4) | no margin calls |
| `notices.signer` | `{ signerStaffId, letterheadFileKey }` | REQUIRED (PO v6.stage6 "4") | notices refused |
| `collection.minimumFieldPayment` | `ANY \| AT_LEAST_PAISE \| FULL_INTEREST` (+ paise) | REQUIRED (6#6) | field payments refused |
| `collection.fieldCash` | `{ allowed, perCustomerPerDayPaise, carryMaxPaise }` | REQUIRED (6#25) | field cash refused |
| `collection.callHours` | `{ from, to }` | REQUIRED (6#30) | call buttons warn "call hours not set" (no block) |
| `collection.targets` | `{ basis: AMOUNT \| PERCENT_OF_DUE, incentiveRule: NONE \| PCT_ABOVE_TARGET … }` | REQUIRED (6#26, S6-Q6) | performance shown without target |
| `recovery.triggers` | `{ afterMaturityDays?, interestUnpaidMonths?, marginCallMissed, untraceableDays?, confirmer: OH_WITH_MD_INFORMED \| MD }` | REQUIRED (6#8) | no recovery case can open |
| `recovery.steps` | ordered step list (S6-Q2) | REQUIRED (S6-Q2) | same |
| `recovery.notices` | `{ count, gapsDays[], finalToSaleDays }` | REQUIRED (6#9) | same |
| `recovery.noticeDelivery` | `{ methods: [REGISTERED_POST_AD, WHATSAPP, BY_HAND], allAddresses, ifReturned, newspaper: { tamil?, english?, daysBeforeSale } \| null }` | REQUIRED (S6-Q3) | same |
| `recovery.valuation` | `{ valuers: APPRAISER_AND_INDEPENDENT \| APPRAISER_ONLY, reserveBps, reauction: { afterDays, atBps } \| MDS_DECIDE }` | REQUIRED (6#13) | sale refused |
| `recovery.saleMethod` | `{ kind: AUCTION_LICENSED \| AUCTION_STAFF_WITNESSES \| BEST_OF_OFFERS, witnesses?, offers?, minBidders, advanceBps, balanceHours }` | REQUIRED (S6-Q4) | sale refused |
| `recovery.saleScope` | `ONE_JEWEL_AT_A_TIME \| ALL_TOGETHER` | REQUIRED (S6-Q5) | sale refused |
| `recovery.redemptionUntil` | `UNTIL_SALE \| DAYS_BEFORE_SALE` (+ days) | REQUIRED (S6-Q5) | sale refused |
| `recovery.interest` | `UNTIL_SALE \| STOPS_AT_FINAL_NOTICE` | REQUIRED (6#16) | sale refused |
| `recovery.proceedsOrder` | ordered buckets | REQUIRED (6#17) | sale refused |
| `recovery.chargeableCosts` | list of (cost kind, FIXED paise \| ACTUAL) | REQUIRED (6#18) | costs cannot be charged |
| `recovery.surplus` | `{ days, unclaimedMonths, thenAction }` | REQUIRED (6#19) | sale refused |
| `recovery.shortfall` | `{ action: LEGAL \| WRITE_OFF \| MD_DECIDES, writeOffBy: BOTH_MDS \| ONE_MD_UP_TO }` | REQUIRED (6#20) | sale refused |
| `recovery.approvals` | `{ sale: BOTH_MDS \| ONE_MD, pause: ONE_MD_DAYS \| OH }` | REQUIRED (6#21) | sale / pause refused |
| `recovery.settlement` | `{ allowed, floor: PRINCIPAL \| PCT_OF_DUES \| MDS_DECIDE }` | REQUIRED (6#24) | settlement refused |
| `waivers.limits` | `{ items: [PENAL, INTEREST, MIN_DAYS, CHARGES, PRINCIPAL], perLoanMaxBps, perCustomerYearPaise }` | REQUIRED (6#22) | waivers refused |
| `waivers.approvals` | amount bands → role; `autoSmallPenal: NEVER \| UP_TO_PAISE` | REQUIRED (6#23) | waivers refused |
| `collection.promiseGraceHours` | int | DV 6.122 (2 h) | — |
| `collection.promises` | `{ maxDaysAhead 7, noTimeMeans BRANCH_CLOSE, mustCoverInterest true, perMonthBeforeEscalation 3, brokenToDeptHead 2, brokenToOh 3, followUpHours 24 }` | DV 6.120–6.130 | — |
| `collection.list` | `{ readyBy "08:00", joinAfterDueDays 1, emiJoinAfterDays 3, capPerCollector 40, contactEveryDays 7, visitAfterCalls 3, visitAfterDays 30, weights {amount 34, days 33, ltv 33} }` | DV 6.092–6.098 | — |
| `collection.outcomes` | list + which need a note | DV 6.099, 6.102 | — |
| `reminders.schedule` | `{ beforeDueDays [3, 0] (PDF), overdueEveryDays 7, stopAtOverdueDays 90, maturityDays [15, 3], holidayShift PREVIOUS_WORKING_DAY, combinePerCustomer true }` | PDF + DV 6.044–6.056 | — |
| `risk.bandTasks` | `{ raiseOn: EVERY_MOVE_UP, deptHeadCopyTopBands 2, repeatDays 3, morningListTo [MD, OH] }` | DV 6.016–6.022 | — |
| `risk.rateMissingAlertAt` | "10:00" | DV 6.009 | — |
| `marginCall.noticeApproval` | `OH_EACH \| AUTOMATIC` | DV 6.136 (OH each) | — |
| `topUp.offerList` filters | as DV 6.028–6.034 | DV (3b list reads them) | — |

`whatsapp.templates.reminder` and the old 3-limit `ltv.bands` default are retired (no longer read; settings screen hides
the old reminder wording). `payments.upiVpa` stays 3b's.

## 8. Action items & alerts (registered kinds)

`risk.bandUp` (collector; closes on move down / action) · `risk.topBand` (OH + MDs, PDF) · `risk.bandChanges` (morning
list, manualDone) · `risk.rateNotApproved` (MDs) · `risk.valueUnknown` (OH, imported loans without weight) ·
`collection.listReady` · `collection.carriedOver` (dept head) · `collection.promiseDue` · `collection.promiseBroken`
(collector → dept head → OH per counts) · `collection.callBack` · `collection.paymentTrace` (Accounts) ·
`collection.fieldCashNotHandedIn` (OH) · `reminders.unsent` (dept head) · `reminders.templateMissing` (MD) ·
`templates.toApprove` (MD) · `marginCall.noticeToApprove` (OH) · `marginCall.deadlineNear` · `marginCall.lapsed` ·
`recovery.toConfirm` · `recovery.stepDue` · `recovery.saleToApprove` (via chain) · `recovery.pledgedLotRelease` (Banker,
until Stage 7) · `recovery.surplusDue` (Accounts) · `waiver.toApprove` (via chain) · `waiver.lapsed` ·
`collection.settingsMissing` (one per key; closes when set). Top-band and margin-call alerts to MDs also go into the
Stage 10 morning brief later.

## 9. Worker jobs (IST; cadences are operational)

`revaluation-run` `*/2 * * * *` (drains the outbox) · `revaluation-nightly` `30 1 * * *` · `rate-missing-check` `*/15 9-12 * * *` ·
`reminders-build` `0 6 * * *` · `reminders-carry` `55 23 * * *` · `collection-list-build` `30 6 * * *` ·
`promises-watch` `*/10 * * * *` · `margin-call-watch` `15 * * * *` · `recovery-watch` `0 7 * * *` ·
`waiver-lapse` `30 0 * * *` · `field-cash-watch` `0 21 * * *`. All idempotent per business key, `skipLocked`, one bad
row never stops the run.

## 10. Documents (DigitalVetri writes the wording; an MD approves; Tamil and English separate; the customer's language)

- **Margin-call notice** (PDF branded, letterhead + signer from `notices.signer`): loan, LTV, required payment, required
  extra gold (g of 916 + ₹), deadline, how to pay (UPI link/QR).
- **Recovery notices** 1..n and the final notice (valuation and auction invitation if the lawyer agrees, DV 6.174),
  newspaper notice text when configured; postal proof uploaded per notice.
- **Sale records**: valuation report(s), bidders and bids, buyer ID and payment proof, witness signatures, notices with
  postal proof (DV 6.175; retention 8 years DV 6.190 — enforced by Stage 8 retention rules).
- **Sale intimation / surplus advice** to the customer.
- **Receipt waiver line** (3b receipt renderer gains the line).
- Reminder messages (`wa.me` text) — templates per kind × language.
Every document goes through the `document_jobs` outbox and the one document path; every page prints "DRAFT wording" until
the template version is APPROVED (3a pattern) — but **nothing is sent to a customer from a DRAFT template**.

## 11. Reports & dashboard

Dashboard tiles (§2.5); band distribution and band-change list; stress-test result table (export); overdue ageing (PDF
buckets, by concern, branch, type, scheme, collector, band); monthly waiver report; collector performance (day / week /
month; PDF metrics + DV extras; target vs collected); margin calls open/met/lapsed; recovery cases by step (monthly to MDs
and OH, DV 6.191). All Excel exports via `write-excel-file`, audited, permission-scoped.

## 12. Gate — "matches the PDF §10; every figure from the engine"

1. **PDF checklist test**: a table-driven test with one row per PDF §9.1 and §10.1–10.2 sentence → the code path and the
   test that proves it (8 cycle steps, 4 leakage bullets, 5 gold-value bullets).
2. **Revaluation property tests**: band transitions for random rate paths; idempotent per rate version; Σ loans per band =
   live loans with a known value; unset bands → no band; per-loan vs per-customer scope; boundaries (limit − 1 bp / = /
   + 1 bp) for every band and both preset shapes.
3. **Reminder amounts = engine to the paisa**: every reminder's amount and break-up equal `loanDues(asOf)` on randomised
   loans (gold and EMI); holiday shift; combined messages sum.
4. **Promise edge cases** in IST: midnight, no time given, grace hours, partial payments, several loans, payments by any
   mode, reversed payment after KEPT (re-evaluated → BROKEN), DST-free IST.
5. **Money controls**: no money posted from the log dialog (grep + test); waiver only with a COMPLETED request, once,
   inside the payment transaction, within caps; sale only with a COMPLETED RECOVERY_SALE request, never on a frozen or
   pledged lot; surplus payout two-person; proceeds applied in the configured order; ledger balanced.
6. **No message without an approved template** (service + DB check on `reminders.template_version_id`).
7. Every REQUIRED setting refuses/waits with its message and raises its item; I6 replay tests on every mutating action.
8. `pnpm typecheck && pnpm lint && pnpm test`, web build, E2E journey at 6 viewports + axe (no serious/critical), CI green.

## 13. Out of scope / later stages

- Razorpay links and automatic posting, WhatsApp Cloud API sending (Stage 11). AI voice-to-case notes, risk signals,
  morning brief (Stage 10). Deceased-borrower process, retention rules, provisioning/write-off accounting policy, cash
  structuring flags (Stage 8). Incentive payout (Stage 9). Pledge stress effect and pledged-lot release (Stage 7 hooks).
- Call recording (DV 6.107: no). Gold-rate feed (no provider named). Vehicle repossession for bike/car loans (S6-Q2
  "vehicle and unsecured steps" — recorded as a recovery process variant only when MMGC sends it).

## 14. Depends on MMGC's answers (v7 sheet)

| Question | What may change | Built as |
|---|---|---|
| S6-Q1 each loan alone or together | which LTV drives bands/margin calls/recovery | `risk.ltvScope` (both computed) |
| S3-Q14 keep gold of a closed loan for another overdue loan | recovery cross-loan hold | same answer as S6-Q1; if "together", `risk.ltvScope = CUSTOMER_TOTAL` and a 3b closing hold (Stage 3b change, noted §10 of the plan) |
| S6-Q2 recovery steps (and for unsecured/bike/car) | the ordered process | `recovery.steps` (+ variant per loan type when sent) |
| S6-Q3 notice delivery | delivery methods, newspaper notice | `recovery.noticeDelivery` |
| S6-Q4 sale method | auction / offers, bidders, advance | `recovery.saleMethod` |
| S6-Q5 sell one by one; take-back cut-off | sale scope, redemption | `recovery.saleScope`, `recovery.redemptionUntil` |
| S6-Q6 collector incentive | target/incentive rule | `collection.targets` (+ Stage 9 payout) |
| S6-Q7 agreement allows WhatsApp/phone contact | wording only; offers already opt-in only | template wording; no code change |
| S6-Q8 collector code of conduct | document; call hours | `collection.callHours`; document upload |
| S6-Q9 lists (holidays, recovery cases, open margin calls/promises, past notes, FINDINGS) | opening data | holiday screen; opening entry screens for recovery cases / margin calls / promises (OH + second person); past notes import as follow-ups (append-only, source IMPORT) |
| S8-Q2 provision / write-off accounting | WRITE_OFF posting accounts | `recovery.shortfall` + Stage 8 CA setting; Stage 6 posts to a WRITE_OFF expense account |
| S8-Q5 GST on penal/recovery charges | GST on chargeable costs | `recovery.chargeableCosts` reads Stage 8 GST settings when present; until then costs carry no GST line (decided overnight) |
| S8-Q12/13 deceased borrower | recovery pause / heir | pause + Stage 8 process |

## 15. Decided overnight — for the PO to check

- `ltv.bands` is REQUIRED with exactly 4 limits = 5 bands (PO decision 1 Dec 2026: Safe <90, Watch 90–100, High 100–105, Critical 105–110, High critical 110+; overrides PDF §9.1); the MD enters the limits, none preselected.
- `risk.ltvScope` REQUIRED: per-loan and per-customer LTV both computed; the setting picks which drives tasks/margin calls.
- `risk.ltvBasis` REQUIRED (no "principal + interest" default as in the 28 Nov spec).
- Gold-rate feed not built (PDF names no provider); staff keep proposing, MD approves; `risk.rateMissingAlertAt` DV 10:00.
- Voice typing removed from Stage 6 (PDF voice-to-case is Stage 10 AI).
- Queue tabs kept as a screen layout only (engineering), not a rule.
- Reminder offsets 3 days before + due date taken from the PDF as fixed values in `reminders.schedule` (editable).
- No reminder, notice or message is sent from a DRAFT template (`message_templates` APPROVED by an MD); `whatsapp.templates.reminder` retired.
- Waivers posted as an engine WAIVER event (contracts part 2 changes the 3b engine) — engine money review needed.
- `recovery.*` (15 keys) all REQUIRED: no recovery case opens until the lawyer's process is configured.
- Recovery costs carry no GST line until Stage 8's GST settings exist (`recovery.chargeableCosts`).
- `notices.signer` REQUIRED (PO setting): notices refused until set.
- `collection.callHours` REQUIRED but warns only (does not block a call).
- Surplus is paid only to the customer's own verified bank account by a two-person payout (`recovery.surplus`).
- Custody RECOVERY_SALE purpose + EXTERNAL_PARTY party kind added to Stage 4's enums (Stage 4 contract change).
- Field cash posting reuses 3b payments with the COLLECTION role added to `payments.post` only when `collection.fieldCash.allowed`.
- Opening data (open recovery cases, margin calls, promises) entered by OH with a second person confirming (S6-Q9).
