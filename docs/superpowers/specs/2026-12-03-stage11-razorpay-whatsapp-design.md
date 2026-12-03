# Stage 11 — Razorpay UPI payments & WhatsApp Cloud API — Design

- **Date:** 3 Dec 2026 (overnight) · **Status:** draft 3 Dec 2026 (overnight) — for PO review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (§1 "Deferred to the last stage", §5 stage 11 — gate "After Meta approval")
- **Execution plan:** `.superpowers/sdd/stage11/s11-plan.md`
- **Depends on:** Stage 3b (`payments`, `recordPayment`, payment split, receipts, policy type INTEREST_UPI_POSTING, `customer_credit_entries`, `payments.upiVpa`, `document_jobs`), Stage 6 (`reminders` send queue, `message_templates` + versions approved by an MD, `promises`, `margin_calls`, `recovery_cases`, `holidays`), Stage 8 (bank-statement matching, `registerCloseCheck`, the input-GST account, receipt numbering, unidentified money, retention rules). Optional readers wired when merged: Stage 7 (treasury tile, investor and IPM messages), Stage 9 (payslips), Stage 10 (inbound voice-note text, document classification, morning brief).
- **External prerequisites:** a Razorpay account in MMGC's name with the products the PO confirms (§16) and Meta's approval of the WhatsApp Business account and number (parent spec §1). Everything is built and tested against fake adapters first; the live connection is switched on only after §12's readiness proof.

## 0. Sources and precedence

1. **The proposal PDF** (`.superpowers/sdd/proposal.txt`) — §1 ("Automatic WhatsApp reminders with UPI payment links; payments posted and receipted without staff"), §3 ("Automatic, reviewed — A UPI interest payment is posted the moment the bank confirms it" — "the system acts; a person reviews a daily list"), §4 ("Customers never log in; they receive receipts, payment links, reminders and statements on WhatsApp"), §7.1 (agreement, appraisal slip and receipt "sent to the customer on WhatsApp"), §7.7 ("statements go to investors on WhatsApp"), §8.3 ("a document a customer sends to MMGC's WhatsApp number is filed to their record automatically"; "missing items can be requested on WhatsApp in one tap"), §8.4 (WhatsApp receipts, reminders, statements and payment links), §10.1 steps 2–4 (reminders three days before and on the due date; "Every reminder carries a UPI payment link, and every loan has its own UPI QR code on its receipt"; "the payment gateway confirms the payment, the system records it against the right loan, and the customer receives a receipt"), §12.1 ("Interest paid by UPI — Payment confirmed by the payment gateway — Posted instantly"; "money is always released by Accounts, with a second person checking"), §14 ("payslips on the app and by WhatsApp"), §16.2 ("Interest paid by UPI — 5 minutes to match — No staff time"), §17 (secrets, audit), §18 ("outside services such as … UPI and WhatsApp plug in at the edge"), §20.1 ("Preferred payment gateway and optional services"). It wins over everything except product-owner decisions.
2. **Product-owner decisions:** parent spec §1 (Razorpay and WhatsApp Cloud API deferred to the last stage; `wa.me` and staff-entered UPI until then); PO 2–3 Dec (one MMGC company; cash / UPI / bank transfer only, no cheques; one MD changes settings alone, live at once; Tamil and English messages kept separate, chosen per customer, DigitalVetri writes wording, the MD approves; WhatsApp Cloud API after Meta approval; **Razorpay set-up details and paid extras are discussed with the PO when Stage 11 starts**); `docs/client-questions/source/v7/po-answers.json` stage11 item 1 ("Auto-debit optional, shown prominently to the customer so they can choose") and item 2 ("Razorpay; one account per company still to confirm with MMGC in setup details" — one company, so one account, confirmed in §16); v6 stage11 items 1–5 removed from the client sheet ("discuss with PO when Stage 11 starts").
3. **Settings build list** (`docs/client-questions/source/v4/settings-list.json`, stage11 items 11#1–11#9, 11#12–11#14): each is a **REQUIRED** MD setting with **no default**; every listed option is built, except options the PO removed (cheques; per-company accounts).
4. **DigitalVetri internal defaults** (`docs/client-questions/source/v3/defaults/stage11.json`): seeded and editable ("DigitalVetri default — change in Settings"), cited "DV 11.xxx". A DV value that moves money or lets money out is **not** seeded; it becomes REQUIRED with the DV value shown as the suggested option. DVs written "per concern" are read as one company with a concern column (DV 11.015, 11.041, 11.073, 11.106).
5. Anything in none of these: an MMGC money / business rule is a **REQUIRED** MD setting (§15); an engineering choice takes the safest, simplest option (§15). Razorpay and Meta account facts are **open items for the PO** (§16), never assumed.

## 1. Decisions

| Topic | Decision | Source |
|---|---|---|
| Gateway | Razorpay, one MMGC account (one company). Product choice, fees and settlement terms are open items (§16). | PO stage11 item 2, PO 2 Dec |
| Edge adapters | `@mmgc/integrations` holds the `PaymentGateway` and `WhatsAppSender` interfaces, the Razorpay and Cloud API adapters and fakes. Domain and modules call only the interfaces. | PDF §18, parent spec §3.2 |
| Posting | A confirmed gateway payment is posted only through 3b `recordPayment` (same split, same receipt series, same ledger rules). No second posting path. | PDF §10.1 step 4, DV 11.078 |
| Automatic posting | Runs only as the 3b policy INTEREST_UPI_POSTING with the scope the MD sets in `onlinePayments.autoCredit` (REQUIRED, 11#8). Until set, and during the trial (DV 11.038), every gateway payment waits on Accounts' list. Each automatic posting records the policy version and the data used (PDF §12.2). | PDF §3, §12.1–12.2 |
| Who switches automatic posting | One MD, alone, live at once (PO 2 Dec). DV 11.039 "two MDs to switch on" is **not** built. | PO 2 Dec |
| Money leaving | Refunds are money out: prepared by one person and approved by a different one in MMGC-360 (OH above the `onlinePayments.refunds` limit). The Razorpay dashboard is view-only (DV 11.096). | PDF §3, §12.2, §17 |
| Gold | A payment never releases gold: closure and hand-back stay at the counter (11#8 option a text; PDF §12.2 "Policies never move physical gold"). | PDF §12.2 |
| Auto-debit | Optional for the customer, shown prominently so they can choose (PO). Built behind `autoDebit.enabled`, off until the PO confirms the Razorpay mandate product (§16). | PO stage11 item 1 |
| Messages | WhatsApp Cloud API directly with Meta (DV 11.114) once Meta approves; one number for MMGC, text names the concern (DV 11.106). Until then, and whenever a template is not approved by Meta, messages fall back to the Stage 6 `wa.me` tap (DV 11.134). | parent spec §1 |
| Wording | Only MD-approved template versions are sent (Stage 6 rule), and for the Cloud API also Meta-approved. Tamil and English versions are separate; the customer's own language is used. | PO 2 Dec, Stage 6 |
| SMS | Not built (DV 11.140, 11.141). | DV |
| One company | One gateway account, one receivable, one WhatsApp number; concern is a report dimension. | PO 2 Dec |
| No cheques | Not relevant to online payments; "cheque bounce" charges are not used for mandates — a failed debit charge is its own REQUIRED setting (11#9). | PO 2 Dec |

## 2. Scope (PDF section by section)

### 2.1 Payment links (PDF §1, §8.4, §10.1 step 3)
"Every reminder carries a UPI payment link." A **payment link** is created through the gateway for a customer and one or more loans:
- **From reminders:** Stage 6 builds the `reminders` row with the engine amount and break-up; Stage 11 creates the link for the amount `onlinePayments.linkRules` asks for (REQUIRED, 11#2: everything overdue / interest only; whether the customer may change the amount; part principal online; minimum ₹; maximum ₹; interest in advance) and puts its short URL in the message. The link replaces the Stage 6 static UPI-id link.
- **From the counter or Collection:** staff with `paymentLinks.create` (Counter / Operations, Collection, OH — DV 11.028) create a link from Customer 360 or the collector's list; the person who sent it or the OH may cancel it with a reason (DV 11.029).
- Links are valid 7 days, then expire; a fresh link with the updated amount goes with the next reminder (DV 11.020). A paid link refuses a second payment (gateway option; DV 11.049).
- Payment methods and fee bearer per `onlinePayments.methods` (REQUIRED, 11#1: UPI only, MMGC pays the fee · UPI + net banking + debit card, customer pays card / net-banking fee + GST · also credit card up to ₹ …). Whatever MMGC chooses must also be a product the PO confirms on the Razorpay account (§16).

### 2.2 A UPI QR for every loan (PDF §10.1 step 3)
"Every loan has its own UPI QR code on its receipt." At booking (3a) and for every live loan at go-live, a **loan-specific QR** is created through the gateway, so any payment through it posts to that loan (DV 11.033); open amount (DV 11.034); switched off when the loan closes, so the gateway refuses later payments (DV 11.035); printed on the receipt and also on the agreement, appraisal slip and statement (DV 11.036). Until Stage 11, 3b prints a static QR of `payments.upiVpa`; the receipt renderer takes the loan QR when one exists, else the static one. Whether the account offers per-loan QR codes (Razorpay "UPI QR codes" / virtual accounts) is an open item (§16); without it the static QR stays and payments through it are matched from the bank statement (Stage 8).

### 2.3 Payments post themselves (PDF §3, §10.1 step 4, §12.1, §16.2)
- Gateway **webhooks** are received at `/api/gateway/razorpay/webhook`, verified by signature (secret from the server key store), stored once per provider event id (replays ignored), and processed by a worker. A missed webhook is caught by polling recent payments every 15 minutes (engineering).
- A captured payment becomes a `gateway_payments` row tied to its link, loan QR or mandate. Its value date for interest follows `onlinePayments.valueDate` (REQUIRED, 11#4: when the customer paid, including Sundays and holidays · when money reaches MMGC's bank · next working day).
- **Posting:** per `onlinePayments.autoCredit` (REQUIRED, 11#8): (a) any amount posted automatically, Accounts reviews a daily list, closure and gold return still at the counter; (b) interest payments only (anything else waits); (c) no automatic posting — Accounts ticks each. Automatic posting is the 3b INTEREST_UPI_POSTING policy: active only when an MD has switched it on, pausable by any MD at once (PDF §12.2), and first runs 14 days alongside manual ticking with no mismatches (DV 11.038) before it posts by itself.
- **Several loans in one payment:** allocation order per `onlinePayments.multiLoanOrder` (REQUIRED, 11#3: oldest due date first · highest LTV first · most overdue first · shared in proportion); within one loan the counter order (3b split).
- **More than due:** per `onlinePayments.excess` (REQUIRED, 11#5: kept as customer credit and refunded on request · applied to the next due · applied to other loans; automatic refund after N days or never) — through 3b `customer_credit_entries`.
- **Receipt:** the same receipt series as counter payments (DV 11.078), sent within a minute of confirmation at any hour (DV 11.079) as a message plus PDF (DV 11.080), marked "Computer-generated receipt; no signature required" (DV 11.081), showing the split (penal, interest, charges, principal), interest paid-up-to date and balance principal (DV 11.082). A GST invoice for any fee in the payment goes with the receipt (DV 11.181, Stage 8 `issueGstInvoice`).
- **Linked effects:** a promise for that customer is marked kept (partly kept for a part payment) (DV 11.056); an open margin call whose loan is back in the safe band closes and the customer is told (DV 11.057; band from `ltv.bands`, 5 bands, Stage 6); a loan in recovery is posted normally and the recovery owner told at once (DV 11.045); frozen gold does not stop a payment (DV 11.046).
- **Held or unmatched:** a payment for a closed loan or one whose gold was sold in recovery goes to the unmatched list (DV 11.044); a payment on a deceased borrower's loan is held for the claimant process (DV 11.047; Stage 8 deceased case); a payer name that differs from the borrower's is posted (if in scope) and listed for Compliance (DV 11.048). Unmatched money is placed by one Accounts person and checked by a second (DV 11.050), within 2 working days, then the OH (DV 11.051); unclaimed beyond Stage 8's `unidentifiedMoney` rule follows that rule.
- **Large payment:** a single online payment above ₹1,00,000 alerts the OH (DV 11.058).
- **Pending / failed:** no receipt until captured; after 24 hours pending Accounts is alerted (DV 11.059); the customer gets "Payment received by your bank, confirmation awaited" (DV 11.060); a failed payment whose money the customer's bank took gets the standard "automatic return in 5–7 days" message (DV 11.061).
- **Gateway down:** staff take UPI into MMGC's bank account as counter bank payments with UTR and proof (3b; DV 11.101). No confirmed online payment for 3 office hours alerts IT and Accounts (DV 11.102).

### 2.4 Settlement, fees and the books (PDF §13.1, §13.2)
- Razorpay pays collected money into MMGC's bank in settlements. Between capture and settlement the money sits in a **GATEWAY_RECEIVABLE** ledger account (DV 11.073, one company); the settlement report is fetched every morning (DV 11.074); each settlement's lines are matched to captured payments, its fees and the GST on fees posted to GATEWAY_FEES and Stage 8's input-GST account (DV 11.015 one company; input credit per Stage 8 `gst.setup`), and the net amount is matched to the bank statement line (Stage 8 bank matching), which clears the receivable.
- A **daily close check** (registered with Stage 8's `registerCloseCheck`): payments posted vs settlements received and matched, every day (DV 11.072); a mismatch is cleared by Accounts within 1 working day, then the OH (DV 11.075). Money held back by the gateway alerts the Accounts Head and OH, and MDs above ₹1,00,000 (DV 11.076).
- **Treasury:** online money not yet settled shows as "arriving tomorrow" (DV 11.077; Stage 7 tile when merged).
- Gateway fees on a loan's payments count in that loan's profit (DV 11.016; Stage 7 profit reads `gateway_payments.fee_paise`). The gateway's monthly GST invoice is entered by Accounts (DV 11.017) through Stage 8 vendor bills.

### 2.5 Refunds and disputes (11#6)
- Refund only from MMGC-360, by two people (DV 11.096): Accounts prepares, a different person approves; above the `onlinePayments.refunds` limit the OH approves (REQUIRED, 11#6). Refund only to the paying account (11#6 suggested option; built as an option of the same setting); who bears the gateway fee on a refunded payment (MMGC / customer / MMGC only if MMGC's error). A refund reverses the 3b payment by a reversal entry, never an edit.
- A **dispute / chargeback** reported by webhook is recorded, the Accounts Head and OH are alerted; if the payment is reversed, the 3b payment is reversed and penal runs from the original due date or the reversal date (11#6 REQUIRED option).

### 2.6 Auto-debit (PO stage11 item 1, 11#9)
"Auto-debit optional, shown prominently to the customer so they can choose." For EMI loans (unsecured, bike, car — 3b) and, if the MD chooses, gold-loan interest (11#9): the customer may sign a mandate (UPI Autopay or e-mandate — product per §16) at booking or later; the offer is shown prominently on the EMI booking screen and the customer's choice (yes / no) is recorded. The debit is attempted on the EMI due date (DV 11.089); a failed debit raises a Collection follow-up and a charge per `autoDebit.failedDebitCharge` (REQUIRED, 11#9: none / ₹ …) through 3b's fee events; the mandate is cancelled when the loan is fully paid and the customer told (DV 11.093). Off until `autoDebit.enabled` is set by an MD after the PO confirms the product.

### 2.7 WhatsApp messages out (PDF §1, §4, §7.1, §7.7, §8.4, §10.1 step 2, §14)
- **Sender:** the Cloud API through `WhatsAppSender`. A message is a row in `whatsapp_messages` built from an MD-approved template version (Stage 6 `message_templates`) that Meta has also approved (new Meta status on the version). A rejected or paused template falls back to the staff `wa.me` tap and IT is told (DV 11.134).
- **What is sent automatically from day one:** receipts, due reminders, loan documents at booking; other kinds after 4 weeks of clean running (DV 11.126), each kind switched by the OH or an MD (DV 11.127). The Stage 6 reminder schedule runs unchanged (DV 11.125; `reminders.schedule`), now sent instead of tapped.
- **Rules:** sending hours 8 am to 8 pm, receipts any time (DV 11.128); one combined message for a customer's loans (DV 11.129); at most 2 automatic messages a day, receipts not counted (DV 11.130); the primary number only (DV 11.131); the customer's chosen language (Stage 2 `preferred_language`; DV 11.133); every message ends with the concern's name and office phone (DV 11.172); company name only, no staff names (DV 11.173); deceased borrowers' families are contacted by phone and letter only (DV 11.170).
- **Consent:** per `whatsapp.consent` (REQUIRED, lawyer, 11#13: service messages without consent, offers need consent · no messages without consent; existing customers consent at next visit and by a YES reply). A STOP reply opts out (offers always; service messages per the setting); restart by either the customer or at the counter (DV 11.123). Win-back offers (Stage 7) also need the marketing opt-in.
- **Documents sent:** at booking the agreement, appraisal slip with jewel photos and receipt (PDF §7.1, DV 11.175); receipts and GST invoices (DV 11.181); a quarterly statement for all of a customer's loans and on request (DV 11.178–11.180: principal, interest paid-up-to date, interest due, payments in the period, jewels held, next due dates, no LTV); takeover progress messages (old lender paid, gold collected, new loan booked — DV 11.156); missing-document requests in one tap from the Documents tab (PDF §8.3). PDFs are password-protected (first 4 letters of the name + birth year, told at the counter — DV 11.176) and identity numbers masked to the last 4 (DV 11.177).
- **Other recipients (wired when their stage is merged):** investors — money received, payout made, statement, maturity reminder 30 days before, TDS certificate (PDF §7.7, DV 11.200; Stage 7 / 8 consent rule); IPM members — pledge made in their name, release done, interest due (DV 11.203); staff payslips, password-protected, from the same number (PDF §14, DV 11.202; Stage 9; staff consent in the joining papers, DV 11.205); urgent staff alerts (frozen gold, money at risk, escalations) to the OH and MDs (DV 11.204); the morning brief summary with a link (DV 11.206; Stage 10).
- **Delivery:** statuses (sent, delivered, read, failed) come by webhook; read ticks are shown only, never treated as proof (DV 11.138); an undeliverable message tells Collection to call (DV 11.137); customers without WhatsApp get nothing automatic — Collection calls and receipts are printed at the counter (DV 11.139).
- **Number health:** if Meta lowers the number's quality to "low", offers stop automatically and IT and MDs are alerted (DV 11.143). Spend alert per `whatsapp.spendAlert` (REQUIRED, 11#12).

### 2.8 WhatsApp messages in (PDF §8.3, §8.4)
- Inbound messages arrive by webhook into a **conversation** per phone; the sender is matched to a customer by registered phone. Routing and hours per `whatsapp.routing` (REQUIRED, 11#14: payments → team, documents → team, complaints → team, hours, days). Free replies only inside the 24-hour window; after it staff send a "please reply to continue" template (DV 11.186). Free messages may be typed by Counter and Collection (DV 11.195); messages containing ID or account numbers are blocked (DV 11.196); chats are read by Counter, Collection, Compliance, OH and MDs (DV 11.198).
- **Documents:** "a document a customer sends to MMGC's WhatsApp number is filed to their record automatically" (PDF §8.3): photos, PDF and voice notes up to 10 MB (DV 11.189) become `inbound_documents`; matched to one customer they are filed to that customer's Documents with the type proposed (Stage 2 reader / Stage 10 classifier) and **Operations confirms type and customer** before it counts as received (DV 11.188; AI only suggests); no or several matching customers → the "unfiled" list for Operations (DV 11.187); non-documents stay in the chat (DV 10.067). Identity documents then go to Compliance as usual (DV 10.066).
- **Self-service:** "what is my due?" (and "due", "balance", Tamil equivalents) answered automatically only to the registered number with the total and a payment link (DV 11.190, 11.192); also payment link, copy of the last receipt, statement, office hours and address (DV 11.191). A UPI screenshot of a payment made outside the link is read and listed for Accounts to match, as at the counter (DV 11.194; Stage 8 payment-proof flow).
- **Complaints:** staff convert a message into a complaint (owner, deadline — Stage 2 / Stage 8 complaints) in one tap; messages with words like "complaint" are flagged (DV 11.193).
- **Voice notes:** the audio is kept with the message; text is shown only when a server speech-to-text adapter exists (Stage 10 `SpeechToText` — open item there); until then staff listen (DV 11.199 read as "when available").
- **Number change:** only at the counter with the customer present, after a one-time code to the new number (DV 11.132).

## 3. Data model (Stage 11 contracts; provisional migrations 0046 DDL / 0047 guards / 0048 integration reserved)

**Enums (grow only):** `payment_mode` + GATEWAY (with `payments.gateway_method` UPI / NETBANKING / DEBIT_CARD / CREDIT_CARD and `payments.gateway_payment_id` UNIQUE, set together by CHECK); `account_kind` + GATEWAY_RECEIVABLE (asset), GATEWAY_FEES (expense) (domain `ACCOUNT_KIND_TYPES` and the DB CHECK kept equal); `ledger_txn_kind` + GATEWAY_SETTLEMENT, GATEWAY_FEE, GATEWAY_REFUND (one posting per source); `document_type` + WHATSAPP_INBOUND; `customer_event_kind` + WHATSAPP_CONSENT, AUTO_DEBIT_MANDATE; `ai_purpose` unchanged (Stage 10 owns classification).

| Table | Purpose / key guards |
|---|---|
| `gateway_connections` | one row per provider: mode TEST / LIVE, status NOT_SET_UP / TRIAL / LIVE / PAUSED, readiness evidence (§12.6), key id fingerprint only — secrets never in the DB (server key store, DV 11.097); status changes audited |
| `gateway_events` | append-only: provider event id UNIQUE, type, received at, signature verified (must be true to process), payload encrypted (vault helper; clear columns: ids, amounts, status only), processed at, outcome |
| `payment_links` | ref, customer, loans (array), purpose (REMINDER / COUNTER / SELF_SERVICE), amount paise + break-up (engine figures at creation), allows-amount-change flag, gateway link id UNIQUE, short URL, expires at, status CREATED → SENT → PAID / EXPIRED / CANCELLED (forward only), created by, cancelled by + reason, reminder id |
| `loan_upi_qrs` | loan (one ACTIVE per loan, partial unique), gateway QR id UNIQUE, image key, status ACTIVE → CLOSED (set when the loan closes, same transaction) |
| `gateway_payments` | gateway payment id UNIQUE, source (LINK / LOAN_QR / MANDATE / UNKNOWN) + id, amount, fee + tax paise (from settlement), method, captured at, value date, payer name (masked) and payer VPA (vault), status PENDING / CAPTURED / FAILED / REFUNDED / DISPUTED, posting status AWAITING_CHECK / POSTED / UNMATCHED / HELD / REFUND_PENDING, 3b `payment_id` set once, policy version id when posted automatically, placed by / checked by (≠, CHECK) for manual placement |
| `gateway_allocations` | append-only: gateway payment → loan → amount (sums to the payment, deferred check), allocation rule version |
| `gateway_settlements`, `gateway_settlement_lines` | settlement id UNIQUE, gross, fees, tax, net, UTR, settled at, Stage 8 bank line id (set once); lines → gateway payment / refund / adjustment |
| `gateway_refunds` | payment, amount, reason, prepared by, approved by (≠, CHECK; OH above the limit — service + DB via setting snapshot), gateway refund id UNIQUE, status, fee borne by |
| `gateway_disputes` | payment, reason, amount, status OPEN / WON / LOST, reversal payment id |
| `auto_debit_offers` | append-only: customer, loan, shown at, choice YES / NO / LATER, by (proves the prominent offer) |
| `auto_debit_mandates` | customer, loan, method (UPI_AUTOPAY / EMANDATE — per §16), gateway token / mandate id UNIQUE, max amount, status PENDING → ACTIVE → CANCELLED / FAILED, consent document, cancelled reason |
| `mandate_debits` | mandate, due date, amount, attempt no., gateway payment id, status; UNIQUE (mandate, due date, attempt) |
| `whatsapp_consents` | append-only: customer (or staff / investor / IPM member via `subject_type` + id), phone hash + last 4, kind SERVICE / OFFERS, state OPTED_IN / OPTED_OUT, source (COUNTER / YES_REPLY / STOP_REPLY / JOINING_PAPERS), at |
| `message_template_versions` (Stage 6) + columns | `meta_name`, `meta_category` (UTILITY / MARKETING / AUTHENTICATION), `meta_status` NOT_SUBMITTED / PENDING / APPROVED / REJECTED / PAUSED, `meta_checked_at`, variables map; a version may be sent by the API only when MD-APPROVED **and** Meta-APPROVED (DB check on `whatsapp_messages`) |
| `whatsapp_messages` | direction OUT / IN, subject (CUSTOMER / STAFF / INVESTOR / IPM_MEMBER) + id, phone hash + last 4, kind (RECEIPT, REMINDER, LOAN_DOCUMENTS, STATEMENT, PAYMENT_LINK, MISSING_DOCUMENTS, TAKEOVER_PROGRESS, PAYSLIP, INVESTOR_*, IPM_*, STAFF_ALERT, BRIEF, FREE_TEXT, AUTO_REPLY …), template version id, language, media document id, provider message id UNIQUE, channel API / WA_ME_FALLBACK, status QUEUED → SENT → DELIVERED → READ / FAILED (+ reason), conversation id, created by (null = system); outbound contents kept per Stage 8 retention (DV 11.142) |
| `whatsapp_status_events` | append-only status webhooks per message |
| `whatsapp_conversations` | phone hash, matched customer (null / one), team, assignee, window expires at, status OPEN / CLOSED |
| `inbound_documents` | message, media key (S3), proposed type + customer (suggestion), status UNFILED → FILED / NOT_A_DOCUMENT / REJECTED, filed document id (Stage 2 `documents`, source WHATSAPP), confirmed by (Operations) |

**Ledger postings** (all through `post`, balanced, one per source): capture posted through 3b as a payment debiting GATEWAY_RECEIVABLE (instead of BANK); settlement: Dr BANK (net), Dr GATEWAY_FEES (fee), Dr input GST (Stage 8 account), Cr GATEWAY_RECEIVABLE (gross); refund: 3b reversal of the payment + Cr GATEWAY_RECEIVABLE or BANK per the gateway's deduction.

## 4. Flows

1. **Reminder with a link:** Stage 6 builds the reminder (engine amount) → Stage 11 creates the link per `onlinePayments.linkRules` → the template (MD + Meta approved, customer's language) is sent in sending hours within the daily cap → delivered / read statuses → customer pays → webhook → capture → posting (auto per policy, or Accounts' list) → 3b `recordPayment` → receipt by WhatsApp within a minute → promise kept / margin call closed where they apply.
2. **Loan QR:** booking (3a) → `createLoanQr` → printed on receipt, agreement, slip, statement → any payment through it → that loan → same posting path. Closing (3b) → `closeLoanQr` in the same transaction as the closure event (the gateway call through an outbox row, retried until done; the payment arriving in between goes to unmatched).
3. **Counter / Collection link:** staff picks the customer and loans → link created and sent → cancel by sender or OH with a reason.
4. **Manual check (until auto-posting is on, or out of its scope):** Accounts' "online payments to check" list → one person ticks (or, for unmatched, places it and a second person checks) → `recordPayment`.
5. **Settlement:** morning fetch → lines matched → fee / GST posted → bank line matched in Stage 8 → receivable cleared → close check green.
6. **Refund:** request (reason) → second person approves (OH above the limit) → gateway refund (outbox) → refund webhook → 3b reversal + ledger.
7. **Auto-debit:** offer shown at EMI booking (choice recorded) → mandate sign-up link → mandate active → debit on the due date → success posts like any payment; failure → follow-up + charge per setting.
8. **Inbound document:** customer sends a photo → inbound row → matched customer + proposed type → Operations confirms → Stage 2 document (WHATSAPP source) → checklist updated → Compliance verifies identity documents.
9. **Go-live switch:** test mode with fakes → TRIAL on the live account with 10 test payments over 3 days posted, settled and matched (DV 11.100) → an MD switches LIVE → automatic posting trial 14 days alongside manual checking (DV 11.038) → an MD switches it on.

## 5. Screens

`/payments/online` (Accounts: to check, unmatched, held, pending > 24 h, daily review list of automatic postings — PDF §3 "a person reviews a daily list") · `/payments/online/[id]` (gateway payment with allocation explain, posting, refund / dispute) · `/payments/settlements` (each settlement, its lines, fee, GST, bank match) · `/payments/refunds` (prepare / approve) · `/payments/links` (links sent, status, cancel) · Customer 360 slots: "Send payment link" button, "Auto-debit" panel (offer, choice, mandate), "WhatsApp" tab in the timeline (messages with status, conversation) · EMI booking slot: the auto-debit offer, shown prominently · `/whatsapp/inbox` (conversations by team, 24-hour window timer, templates to continue, convert to complaint, documents to file) · `/whatsapp/unfiled` (Operations) · `/whatsapp/outbox` (queued, sent, failed, fallbacks to `wa.me`) · Settings → **Online payments**, **Auto-debit**, **WhatsApp** (consent, routing and hours, message kinds on/off, spend alert, templates with Meta status) · `/admin/integrations` (Owner: connection status, mode, readiness evidence, key rotation date — never the keys). Phone-first for the inbox and Customer 360 slots.

## 6. Permissions (role lists are proposals the controller confirms)

| Permission | Roles |
|---|---|
| `paymentLinks.create` / `paymentLinks.cancel` | OPERATIONS, COLLECTION, OH (DV 11.028) / creator or OH (DV 11.029) |
| `onlinePayments.view` | ACCOUNTS, OH, MD |
| `onlinePayments.check` / `onlinePayments.place` | ACCOUNTS (placer ≠ checker, DV 11.050) |
| `onlinePayments.refund.prepare` / `.approve` | ACCOUNTS / ACCOUNTS (≠ preparer), OH above the limit |
| `settlements.view` | ACCOUNTS, OH, MD |
| `autoDebit.offer` | OPERATIONS (at booking), COLLECTION |
| `whatsapp.inbox` (read + reply) | OPERATIONS, COLLECTION (DV 11.195); read only: COMPLIANCE, OH, MD (DV 11.198) |
| `whatsapp.fileDocuments` | OPERATIONS (DV 11.188) |
| `whatsapp.messageKinds` (switch kinds) | OH, MD (DV 11.127) |
| `whatsapp.templates.meta` (submit / sync Meta status) | IT_ADMIN; approval of wording stays `templates.approve` (MD, Stage 6) |
| `integrations.manage` (mode, readiness, rotation) | MD who is the Owner (DV 11.097) |
| settings (all §7 keys) | MD (one MD alone, PO 2 Dec) |

Two-person (service + DB): unmatched placer ≠ checker; refund preparer ≠ approver; Stage 3a payout rules are untouched (no payout path is added — refunds go through the gateway only after approval).

## 7. Settings

| Key | Shape | Kind | Source | While unset |
|---|---|---|---|---|
| `onlinePayments.methods` | `{ methods: UPI_ONLY \| UPI_NETBANKING_DEBIT \| PLUS_CREDIT_CARD, creditCardMaxPaise?, cardNetbankingFeeBorneBy: MMGC \| CUSTOMER_PLUS_GST }` | REQUIRED (CA for the fee) | 11#1 | no payment links or loan QR created; item |
| `onlinePayments.linkRules` | `{ reminderAsks: ALL_OVERDUE \| INTEREST_ONLY, customerMayChange, partPrincipalOnline, minPaise, maxPaise?, interestInAdvance }` | REQUIRED | 11#2 | reminders keep the static UPI id (Stage 6); no links |
| `onlinePayments.multiLoanOrder` | `OLDEST_DUE \| HIGHEST_LTV \| MOST_OVERDUE \| PROPORTIONAL` | REQUIRED | 11#3 | a multi-loan payment waits on Accounts' list |
| `onlinePayments.valueDate` | `CUSTOMER_PAID \| REACHED_BANK \| NEXT_WORKING_DAY` | REQUIRED | 11#4 | nothing posts (manual or automatic); item |
| `onlinePayments.excess` | `{ handling: KEEP_AS_CREDIT \| NEXT_DUE \| OTHER_LOANS, autoRefundAfterDays: int \| null }` | REQUIRED | 11#5 | an overpaid payment waits on Accounts' list |
| `onlinePayments.refunds` | `{ ohAbovePaise, onlyToPayingAccount, feeBorneBy: MMGC \| CUSTOMER \| MMGC_IF_ITS_ERROR, penalAfterReversalFrom: ORIGINAL_DUE \| REVERSAL_DATE }` | REQUIRED | 11#6 | refunds refused; disputes recorded, reversal waits for an MD |
| `closing.storageCharge` | `{ kind: NONE \| PER_DAY, perDayPaise?, afterDays? }` | REQUIRED | 11#7 | online full-closing payments still post; no charge computed; item |
| `onlinePayments.autoCredit` | `ANY_AMOUNT_DAILY_REVIEW \| INTEREST_ONLY \| ACCOUNTS_TICKS_EACH` | REQUIRED | 11#8, PDF §12.1 | every gateway payment waits on Accounts' list |
| `autoDebit.rules` | `{ enabled, alsoGoldInterest, failedDebitCharge: NONE \| { paise } }` (offer is optional for the customer — PO) | REQUIRED | 11#9, PO stage11 item 1 | no mandate offered; item |
| `whatsapp.spendAlert` | `{ monthlyAlertPaise }` | REQUIRED | 11#12 | API sending allowed only in TRIAL; item |
| `whatsapp.consent` | `{ mode: SERVICE_WITHOUT_CONSENT \| NO_MESSAGES_WITHOUT_CONSENT, existingCustomers: NEXT_VISIT_AND_YES_REPLY \| … }` | REQUIRED (lawyer) | 11#13 | only customers with recorded consent get API messages; the rest stay on `wa.me` |
| `whatsapp.routing` | `{ payments: team, documents: team, complaints: team, hours: {from,to}, days }` | REQUIRED | 11#14 | inbound goes to the OH's inbox; out-of-hours auto-reply off |
| `onlinePayments.links` | validity 7 days, fresh link with next reminder | DV default 11.020 | — | — |
| `onlinePayments.loanQr` | loan-specific, open amount, closed at closure, printed on receipt / agreement / slip / statement | DV default 11.033–11.036 | — | — |
| `onlinePayments.autoCreditTrial` | 14 days alongside manual with no mismatch | DV default 11.038 | — | — |
| `onlinePayments.watch` | unmatched 2 working days → OH, large > ₹1,00,000 → OH, pending 24 h → Accounts, no confirmation 3 office hours → IT + Accounts, held > ₹1,00,000 → MDs | DV default 11.051, 11.058, 11.059, 11.102, 11.076 | — | — |
| `onlinePayments.effects` | promise kept on payment, margin call closes when safe, recovery owner told, payer-name mismatch to Compliance | DV default 11.056, 11.057, 11.045, 11.048 | — | — |
| `onlinePayments.receipt` | same series, within a minute, message + PDF, computer-generated line, contents | DV default 11.078–11.082 | — | — |
| `settlements.rules` | fetch 07:00, mismatch 1 working day → OH, close check daily | DV default 11.072, 11.074, 11.075 | — | — |
| `whatsapp.sending` | hours 08:00–20:00 (receipts any time), combined message, 2 a day, primary number, kinds automatic from day one (receipts, reminders, booking documents) others after 4 weeks, quality-low stops offers | DV default 11.125–11.131, 11.126, 11.143 | — | — |
| `whatsapp.documents` | booking set, quarterly statement + on request, one statement for all loans, PDF password rule, masking, GST invoice with receipt | DV default 11.175–11.181 | — | — |
| `whatsapp.inbox` | 24-h window template, unfiled list, Operations confirms, file types 10 MB, auto due reply to registered number with total + link, self-service items, complaint flag words | DV default 11.186–11.194 | — | — |
| `whatsapp.otherRecipients` | investor kinds, IPM kinds, payslips, urgent staff alerts to OH + MDs, brief summary | DV default 11.200–11.206 | — | — |

Secrets (Razorpay key id / secret, webhook secret, Meta access token, app secret) are **not settings**: they live in the server key store, set by the Owner, rotated every 12 months and at once when a holder leaves (DV 11.097, 11.098); the app shows only a fingerprint and the rotation date. One MD saves settings alone, live at once, audited (PO 2 Dec); every REQUIRED key raises `integrations.settingsMissing` until saved.

## 8. Action items and alerts

`integrations.settingsMissing` · `onlinePayments.toCheck` (Accounts) · `onlinePayments.unmatched` (Accounts; OH after 2 working days) · `onlinePayments.held` (deceased / closed loan) · `onlinePayments.pendingLong` · `onlinePayments.large` (OH) · `onlinePayments.silence` (IT + Accounts) · `onlinePayments.payerNameMismatch` (Compliance) · `onlinePayments.dailyReview` (Accounts — the list of automatic postings) · `settlements.mismatch` · `settlements.held` · `refunds.toApprove` · `disputes.open` · `autoDebit.failed` (Collection) · `whatsapp.templateRejected` (IT) · `whatsapp.undeliverable` (Collection) · `whatsapp.unfiled` (Operations) · `whatsapp.windowClosing` (assignee) · `whatsapp.complaintFlag` · `whatsapp.qualityLow` (IT + MDs) · `whatsapp.spendAlert` (MDs) · `integrations.keyRotationDue` (Owner).

## 9. Worker jobs (IST; cadences operational)

`gateway-webhook-drain` every minute · `gateway-poll` every 15 min (missed webhooks) · `gateway-outbox` every minute (QR close, refunds, link cancel — retried) · `gateway-settlement-fetch` 07:00 · `online-payments-watch` hourly (pending, unmatched, silence in office hours) · `payment-link-expire` hourly · `auto-debit-run` 07:30 on due dates · `whatsapp-send` every minute (queue, hours, caps, consent) · `whatsapp-status-drain` every minute · `whatsapp-template-sync` hourly (Meta status) · `whatsapp-statements` 1st of each quarter 09:00 · `whatsapp-window-watch` every 15 min · `whatsapp-spend-check` daily 09:00 · `integrations-key-rotation` monthly.

## 10. Documents and message templates (wording by DigitalVetri, Tamil and English kept separate, the MD approves; Meta approves each template; "DRAFT wording" until the MD approves)

Online receipt (3b receipt with the computer-generated line and the loan QR) · payment-link reminder (each Stage 6 reminder kind gains the link variable) · pending / failed payment messages (DV 11.060, 11.061) · loan documents at booking · quarterly statement · missing-document request · takeover progress (3 messages) · "please reply to continue" · auto due reply · out-of-hours reply · auto-debit offer and mandate confirmation / cancellation · failed-debit notice · margin-call-cleared message · investor, IPM member and payslip messages (with their stages) · urgent staff alert · consent request (YES to opt in) and STOP confirmation. S11-Q1 (MMGC's current message examples, optional) only informs wording. Every outbound PDF goes through `document_jobs`.

## 11. Reports and dashboard tiles

Online payments by day / method / auto vs manual; unmatched and held ageing; settlements and fees (₹ and % of collections) by month; refunds and disputes; auto-debit sign-ups, success and failure rates; messages sent / delivered / read / failed by kind and language, fallbacks to `wa.me`, opt-outs; inbound by team, response times inside the window; WhatsApp spend vs alert. Tiles: "Online collections today", "To check / unmatched", "Arriving tomorrow" (Stage 7 treasury when merged). Excel export for each (audited).

## 12. Gate — "After Meta approval" made concrete

1. **Posting:** a captured payment posts exactly once through 3b `recordPayment` — webhook replays, the poll and a double tap never create a second payment (real-DB tests, two workers on separate connections); the allocation rules (every option of 11#3, 11#4, 11#5) equal hand calculations to the paisa; no posting while `onlinePayments.autoCredit` is unset or the policy is paused.
2. **Signature:** an unsigned or wrongly signed webhook is stored as rejected and never processed (Razorpay and Meta).
3. **Books:** capture → settlement → bank match leaves GATEWAY_RECEIVABLE at zero for the settled payments; fees and input GST posted; the Stage 8 close check passes on a clean day and fails on a missing settlement.
4. **Two-person:** unmatched placement and refunds refused for one person (service and DB, as the app user).
5. **Messages:** nothing is sent from a template that is not MD-approved and Meta-approved; hours, caps, consent and opt-out enforced (tests with a fixed `now`); fallback to `wa.me` on rejection.
6. **Readiness on the live account (DV 11.100):** 10 test payments posted, settled and matched in the daily close over 3 days; a WhatsApp template of each automatic kind delivered to test numbers in Tamil and English; evidence attached in `/admin/integrations` before an MD switches LIVE.
7. Typecheck, lint, all tests, web build, CI green on the integration branch; E2E journey (fake gateway and fake sender) at 6 viewports with axe (no serious / critical).

## 13. Out of scope / later

SMS (DV 11.140); Account Aggregator bank fetch (PO); a customer portal or login (parent spec §9); a verified-badge application (DV 11.110 — open item); a WhatsApp partner / BSP (DV 11.114: direct with Meta); server speech-to-text of customer voice notes (Stage 10 open item); credit card acceptance unless chosen in 11#1 and offered on the account; gold-rate feed (none in the PDF); paying out loans through Razorpay (payouts stay with 3a's two-person bank / UPI / cash payouts).

## 14. Depends on MMGC's answers

| Question | What may change | Built as |
|---|---|---|
| S11-Q1 examples of current customer messages (optional) | template wording only | DigitalVetri writes; the MD approves |
| 11#1–11#9, 11#12–11#14 (settings list, answered in Settings) | methods, link rules, allocation, value date, excess, refunds, storage charge, auto-posting scope, auto-debit, spend, consent, routing | REQUIRED settings above |
| S8 answers on GST input and receipts (Stage 8) | fee posting | Stage 8 `gst.setup` |

No answer requires a schema change. Razorpay and Meta account facts are not MMGC questions here — they are the PO's open items (§16).

## 15. Decided overnight — for the PO to check

1. Automatic posting is only the 3b INTEREST_UPI_POSTING policy, scoped by `onlinePayments.autoCredit`; while unset every gateway payment waits for Accounts — `onlinePayments.autoCredit`.
2. One MD switches automatic posting and the live connection on alone; DV 11.039 "two MDs" is not built — `onlinePayments.autoCredit`, PO 2 Dec.
3. Nothing posts while the value-date rule is unset — `onlinePayments.valueDate`.
4. Multi-loan and overpaid payments wait for Accounts until their rules are set — `onlinePayments.multiLoanOrder`, `onlinePayments.excess`.
5. Refunds are prepared and approved by two people in MMGC-360; the Razorpay dashboard is view-only — `onlinePayments.refunds`, DV 11.096.
6. Auto-debit is built but stays off until the PO confirms the mandate product; the customer's yes / no to the prominent offer is recorded — `autoDebit.rules`.
7. A failed debit charge is its own REQUIRED setting, not the "cheque bounce" charge (no cheques) — `autoDebit.rules.failedDebitCharge`.
8. Gateway money sits in one GATEWAY_RECEIVABLE account (one company) until the settlement matches the bank — DV 11.073 read as one company.
9. Gateway fees post to GATEWAY_FEES with input GST per Stage 8's CA setting — DV 11.015 read as one company, `gst.setup`.
10. API messages need MD approval and Meta approval of the template version; otherwise the `wa.me` tap continues — `message_template_versions.meta_status`.
11. Customers without recorded consent stay on `wa.me` until the lawyer-backed consent rule is set — `whatsapp.consent`.
12. API sending stays in TRIAL until the monthly spend alert is set — `whatsapp.spendAlert`.
13. Inbound documents are always confirmed by Operations before they count (AI only suggests) — DV 11.188, PO 3 Dec.
14. Customer voice notes are kept as audio; text only once a speech-to-text service is chosen (Stage 10 open item) — DV 11.199.
15. Secrets live in the server key store held by the Owner, never in settings or the database — DV 11.097.
16. Without per-loan QR on the account, receipts keep the static UPI QR and those payments are matched from the bank statement — `onlinePayments.loanQr`, §16.
17. Card and net-banking fees borne by the customer need the CA's GST treatment — `onlinePayments.methods`.
18. A missed webhook is caught by a 15-minute poll (engineering).
19. A payment through Razorpay is recorded with payment mode GATEWAY (`gateway_method` UPI by default) so it books to the gateway receivable until settlement, not to a bank account. This adds no new way to pay: it is UPI unless 11#1 allows more (`onlinePayments.methods`); the PO allowed cash, UPI and bank transfer.

## 16. Open items for the PO at Stage 11 start (not assumed; discussed before the contracts task)

**Razorpay:**
1. Account owner and KYC: MMGC's legal entity and the person who signs; which bank account receives settlements.
2. Products to enable (some are paid extras): payment links; UPI QR codes per loan (or virtual accounts / Smart Collect); UPI Autopay and / or e-mandate (eNACH) for auto-debit; refunds; webhooks.
3. Payment methods to activate (ties to 11#1) and whether credit cards are allowed.
4. Fees and GST per method, any fixed monthly charge, who bears them (ties to 11#1 and DV 11.015).
5. Settlement schedule (T+1 or other), instant settlement (paid extra?), and held-money rules.
6. Dashboard users and their roles (view only, DV 11.096); who holds the API keys and the webhook secret (the Owner, DV 11.097) and the rotation routine.
7. Test-mode access for the build and the live readiness test (DV 11.100).

**Meta / WhatsApp (settings 11#12 parts):**
8. Meta approval status and Business account owner; billing (MMGC's card, DV 11.113).
9. Sending number (a new dedicated number suggested), display name, logo, address, hours; what happens to the old office number (auto-reply on that phone, DV 11.107).
10. Verified badge (DV 11.110: no) and template categories / costs (utility vs marketing).
11. Who at DigitalVetri submits templates and how Meta rejections are handled.
