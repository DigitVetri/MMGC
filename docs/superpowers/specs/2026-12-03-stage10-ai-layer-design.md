# Stage 10 — AI layer — Design

- **Date:** 3 Dec 2026 (overnight) · **Status:** draft 3 Dec 2026 (overnight) — for PO review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (§5 stage 10, §3.2 module `ai`, §7.1 "AI never approves, moves money or releases gold")
- **Execution plan:** `.superpowers/sdd/stage10/s10-plan.md`
- **Depends on:** Stage 2 (`@mmgc/ai` provider, `FakeAiProvider`, `logAiCall` / `ai_calls`, `DOCUMENT_SCHEMAS`, masking, documents and checklists, Customer 360), Stage 3a (appraisal and jewel photos, workflow `raiseRequest` / submit, approval summaries, the duplicate-jewel photo-hash hook), Stage 3b (servicing requests, closing hand-back of jewels, payments and proofs), Stage 4 (gold lots, hand-overs with photos, surprise audits, duplicate flag, field PWA). Reads Stages 5–9 through registries (brief figures, Ask tools, copilot checks, signal sources); each later-merging stage registers its own.

## 0. Sources and precedence

1. **The proposal PDF** (`.superpowers/sdd/proposal.txt`) — §15 (all of it), §1 ("Live dashboard, morning brief and plain-English questions answered from live data"), §3 (levels: "Assisted — The system prepares, a person checks — AI reads a lender's receipt; staff confirm the figures"), §8.1 step 4 ("If the QR cannot be read, AI reads the printed card instead and highlights any field it is not fully sure of for staff to confirm"), §8.3 ("Automatic sorting: each upload is recognised … and its details are read"; "Only mismatches between documents reach Compliance for review"), §9.4 ("Release photo match", "Duplicate detection"), §13.1 ("Payment proof reading"), §13.3 (KYC "flags for unusual patterns"), §16.1 (Compliance "Reviewing flagged mismatches"), §17 (masking, audit trail), §18.1 (AI row: "Reads documents, drafts messages and explains numbers; never moves money on its own"). It wins over everything except product-owner decisions.
2. **Product-owner decisions:** PO stage10 item 3 — "AI only suggests + reminder pop-ups; a person confirms everything"; PO stage10 item 4 — "All AI helpers at start: document reader, cross-check, copilot, morning brief, jewel photo match, voice notes, Ask MMGC-360"; PO stage10 item 2 (wording by the IT team, MD checks with the lawyer); PO 2–3 Dec (one company — AP, GRC, MAX are concerns for reports only; one MD changes settings alone, live at once; Tamil and English kept separate per customer; Excel only); decision 28 Nov (Stage 4 tolerance; "AI photo match comes in Stage 10"); 1 Dec LTV bands — `ltv.bands` 5 bands, 4 limits (<90, 90–100, 100–105, 105–110, 110+).
3. **Settings build list** (`docs/client-questions/source/v4/settings-list.json`, stage10 items 2, 5, 8, 9, 10, 11): each a **REQUIRED** MD setting with no default, every listed option built. Items 10#6 (screenshot credit) and 10#7 (payout account types) are money rules owned by **Stage 8** (`payments.screenshotCredit`, `payouts.accountRule`); Stage 10 only reads them.
4. **DigitalVetri internal defaults** (`docs/client-questions/source/v3/defaults/stage10.json`): seeded and editable ("DigitalVetri default — change in Settings"), cited "DV 10.xxx". None of them moves money or lets gold out; where one would hold or release gold it only ever holds (never releases).
5. Anything in none of these: an MMGC business rule is **REQUIRED** (§15); an engineering choice takes the safest, simplest option (§15).

## 1. Decisions

| Topic | Decision | Source |
|---|---|---|
| What AI may do | Read, check, summarise, draft and answer. Every AI output is a **suggestion** stored in `ai_suggestions`, marked "AI" on screen until a named person confirms, corrects or dismisses it (DV 10.022). AI never approves, never moves money, never releases or moves gold, never sends a customer message by itself. | PDF §15, §18.1; PO stage10 item 3; parent §7.1 |
| Reminder pop-ups | AI findings reach people as in-app pop-ups and My-actions items only ("reminder pop-ups"); the person acts on the normal screen. | PO stage10 item 3 |
| Helpers at go-live | Document reader, cross-document check, case copilot, morning brief, jewel photo match, voice notes and Ask MMGC-360 are **on at go-live** (`ai.helpers` seeded on by the PO decision). Any one MD may switch a helper off or on at once, recorded, all MDs and the OH told (DV 10.003, 10.004; PO 2 Dec). | PO stage10 item 4 |
| Risk signals | Built (PDF §15 lists them; parent §5 row 10), but **off until the MD switches them on** (`ai.riskSignals`, REQUIRED) — the PO's go-live list does not name them. Staff-behaviour signals have their own switch. | PDF §15; §15 item 1 |
| Blocks | AI never blocks. The only "stop" findings are **deterministic data rules** already in the system (missing required document, expired identity document, fewer jewel photos than required, an open document mismatch under `kyc.mismatchAction`); AI-written findings are warnings a person may pass with a reason. | PO stage10 item 3; DV 10.088 |
| Provider | Anthropic's Claude (PDF §15 "AI runs on Anthropic's Claude") through the Stage 2 `@mmgc/ai` provider; the model per helper is configuration, chosen from the current Claude models at build time; changing provider needs an MD's approval and the lawyer's review (DV 10.037). | PDF §15, §18.1; parent §3.3 |
| Privacy | Identity numbers are never sent when a non-AI method works (Aadhaar QR first, PDF §15). For the brief, Ask and signals only loan numbers and amounts go out; names are replaced by tokens and added back inside MMGC-360 (DV 10.026). Document images have numbers not needed for that document covered before sending (DV 10.027). A customer may refuse AI reading: marked "no AI", staff type by hand (DV 10.030). | PDF §15, §8.1, §17 |
| Logging | Every AI call in `ai_calls` (who, helper, model, tokens, cost, outcome — never the prompt). The full answer is kept 30 days in a purgeable payload table, then only the summary (DV 10.034, 10.035); logs kept 8 years; MDs, Compliance and IT Admin may view (DV 10.036). | PDF §15 "Every AI action is logged" |
| Voice | Claude takes text, images and PDFs, not audio. Speech becomes text through a `SpeechToText` interface: the **on-phone browser speech adapter** is built; a server transcription service (a new vendor) is an **open item for the PO**. Claude then turns the text into a structured case note. | PDF §15 "Voice to case"; §15 item 9 |
| Ask MMGC-360 | Answers only through a fixed catalogue of **read tools** that call the existing list / report services **as the asker** (same permission and branch scope as the screens); no SQL is written by AI; every answer lists the records and figures it used, with links. | PDF §15 "within the asker's permissions" |
| Morning brief | Every figure is computed by code from the data (`briefFigureSources`); AI only writes the sentences; a verifier compares every number in the text with the source figures and drops any line that does not match, marked "figure not verified" (DV 10.148). | PDF §15 "Every figure is checked against the data before it is sent" |
| One company | Brief and reports split totals by concern (AP / GRC / MAX) as a report dimension only (DV 10.149). | PO 2 Dec |
| Tamil and English | AI never writes customer papers. Staff questions and voice notes may be Tamil, English or mixed; saved notes are English with the original Tamil kept (DV 10.129, 10.164). | PO 2–3 Dec; DV |

## 2. Scope (PDF section by section)

### 2.1 Document reader (PDF §15 row 1, §8.1 step 4, §8.3, §13.1)
"Reads Aadhaar (when the QR is not usable), PAN, passbooks, lender receipts, bank pledge receipts, release slips and payment screenshots, and fills the fields with a confidence score." "Low-confidence fields are never saved silently; a person always confirms what AI has read."
- **Reader v2** in `@mmgc/ai`: one schema list (`DOCUMENT_SCHEMAS`) grows from Stage 2's AADHAAR_CARD, PAN_CARD, PASSBOOK, CHEQUE to LENDER_RECEIPT (Stage 5), PLEDGE_RECEIPT and RELEASE_SLIP (Stage 7), PAYMENT_PROOF (UPI screenshot, bank advice / NEFT / RTGS confirmation, cash deposit slip — DV 10.058; Stage 8 flow), EXPENSE_BILL (Stage 9 flow), VOTER_ID, DRIVING_LICENCE, PASSPORT (DV 10.050). Fields per DV 10.044–10.050. Earlier stages' readers switch to Reader v2 at integration — one reader, one schema list.
- **Automatic sorting** (PDF §8.3): every upload is classified (DOCUMENT_CLASSIFY); below 90 % confidence staff choose the type (DV 10.064, 10.065).
- **Confidence on screen:** fields below 90 % in red (DV 10.040); below 60 % left blank for typing (DV 10.041); amounts and payment references are retyped, not ticked (DV 10.042); the bank account number is retyped, other identity fields ticked (DV 10.043); handwritten receipts read with every field highlighted (DV 10.051); Tamil print kept as printed plus an English spelling (DV 10.052); a receipt with several loans is split into one entry per loan, each confirmed (DV 10.053); figures that do not add up are all highlighted and retyped (DV 10.054); blurred / dark / cut-off photos are refused with "retake" (DV 10.055); AI's original value is kept in the history when a person corrects it (DV 10.056); expiry dates are read so the Stage 2 expiry alert is set once a person confirms (DV 10.057).
- **Roles:** Counter (Operations), Compliance, Accounts, Banker (DV 10.039); every staff member for their own expense bills (Stage 9 flow).
- **Aadhaar:** the QR path (Stage 2) never calls AI; the printed-card read runs only when the QR is unreadable (PDF §8.1 step 4, §15).
- **When AI is down or slow:** after 20 s manual typing is offered (DV 10.008); staff choose to type or queue the document (DV 10.007); after 15 minutes unavailable IT Admin and the OH are alerted (DV 10.009).
- **Limits:** 30 reads per staff member per hour and 150 per day, nobody exempt; further reads refused until the next hour (staff type) and the OH told (DV 10.010–10.013).
- **Accuracy:** one-tap "AI was wrong" with a reason (DV 10.021); monthly correction report per helper and document type to MDs and OH (DV 10.018, 10.019); a document type whose fields are corrected more than 20 % in a month pauses until an MD reviews (DV 10.020).
- **WhatsApp-filed documents** (Stage 11): Counter staff confirm the fields; identity documents go to Compliance as usual (DV 10.066); a non-document image is not filed (DV 10.067).

### 2.2 Payment proof checks (PDF §13.1 "Payment proof reading", §15 "Risk signals … reused payment proofs")
Stage 8 owns the payment-proof flow (amount, reference and date fill themselves; the person entering confirms; the bank match is the second check) and calls `paymentProofSignals`. Stage 10 fills that hook with: the same UTR / reference seen before, the same image seen before (perceptual hash), proof dated more than 3 days before it is presented (DV 10.062), and an AI look for signs of editing (mismatched fonts, misaligned digits) — **flag only, Accounts decides** (DV 10.063). Whether a payment may be credited on a screenshot before the bank shows it is Stage 8's REQUIRED `payments.screenshotCredit` (10#6).

### 2.3 Cross-document check (PDF §15 row 2, §8.3, §16.1)
"Compares name, date of birth, address and account holder across all of a customer's documents." "Only mismatches between documents reach Compliance for review."
- Fields: name, date of birth, gender, address, bank account holder name, name on PAN (DV 10.068). Names match at 85 % similarity with initials and order allowed to differ (DV 10.069); Tamil compared after transliteration to English (DV 10.070); a year-only date of birth matches the year (DV 10.071); different full dates of birth and different gender are always mismatches (DV 10.072, 10.073); addresses match on the same PIN code (DV 10.074); care-of vs father's name shown side by side only (DV 10.075).
- The comparison itself is code (normalisation, similarity); AI helps only with transliteration and reading — the decision "mismatch" is a rule result, shown with both values.
- Re-runs on every new document or edited detail (DV 10.083); a difference Compliance clears is not flagged again for that customer until a new document changes it (DV 10.084); imported customers are checked at their next visit (DV 10.085); also run for investors, IPM members, nominees and legal heirs (DV 10.086).
- Compliance reviews within 2 working hours, then the OH is told (DV 10.082).
- **What a mismatch does to new loans:** REQUIRED `kyc.mismatchAction` (10#8): blocked until Compliance clears it with a reason / allowed with a warning and Compliance reviews / also an MD when the customer's loans exceed ₹X. While unset, a new loan request for a customer with an open mismatch is refused with "An MD must choose what a document mismatch does, in Settings" (§15 item 4).
- **Face match** (10#2): comparing the counter photo with the Aadhaar photo, flag only for Compliance — REQUIRED `ai.faceMatch` (the lawyer's answer); not run while unset.

### 2.4 Case copilot (PDF §15 row 3)
"Reviews every request before it is submitted: missing documents, weight differences, risky loan-to-value, unusual amounts." Runs on every request type (DV 10.087) at submit, through a `copilotReview` registry in the workflow submit path; the approver sees every finding and every reason (DV 10.089, 10.090); MDs get a monthly list of submissions made despite warnings (DV 10.089); the customer's past requests are shown (returned, approved, overdue — DV 10.105).
- **Built-in checks (code, deterministic):**
  - missing documents for the request type's checklist — STOP (DV 10.088);
  - an identity document expired — STOP; re-KYC due within 30 days — warn (DV 10.101);
  - a jewel with fewer photos than required — STOP (DV 10.102);
  - weight differs from the same jewel's earlier weighing by more than the custody tolerance (`custody.weightToleranceMg`) — warn (DV 10.095);
  - stone / deduction weight above 20 % of gross — warn (DV 10.096);
  - purity above the hallmark or far from the customer's earlier jewels — warn (DV 10.097);
  - gold rate used is not today's approved rate — warn (DV 10.099);
  - loan-to-value within 5 percentage points of the scheme's maximum for a new loan or top-up — warn (DV 10.093);
  - top-up, renewal or part release on a loan in the **100–105 % band or higher** of `ltv.bands` (5 bands, 4 limits) — warn (DV 10.094);
  - repeat customer's amount above 3 × their 12-month average, or a first-time customer above ₹5,00,000 — warn (DV 10.091, 10.092);
  - more than 3 new loans or top-ups in 30 days — warn (DV 10.098);
  - another loan of the customer overdue more than 30 days — warn (DV 10.100);
  - payout bank account added or changed within 7 days — warn (DV 10.103);
  - takeover: lender receipt amount differs from what the customer said by more than ₹1,000 or 2 % — warn (DV 10.104; registered when Stage 5 is merged);
  - an open document mismatch — per `kyc.mismatchAction`.
- **AI part:** a short plain-English summary of the case and any unusual point the rules did not name — always a warning, never a stop.
- Staff may submit past a warning with a reason (DV 10.088); STOPs are fixed first.
- **Learning from returned cases:** when the OH returns a case, its reason may be proposed as a new check for that request type; it becomes active only after an MD approves it (DV 10.106, 10.107).

### 2.5 Jewel photo match (PDF §15 row 4, §9.4)
"Confirms the jewel being released is the jewel that was pledged; flags the same jewel under different customers." "When gold is returned, AI compares the new photos with those taken at pledge and confirms it is the same jewel — protecting MMGC in any dispute."
- **Photos:** 2 per jewel (front and back) on a standard tray, plus one photo of all the loan's jewels together (DV 10.108–10.110) — the appraisal photo requirement (Stage 3a) reads this count.
- **Moments:** return to the customer (3b closing / part release hand-back), custody hand-overs, surprise audits, gold back from a bank pledge, gold received in a takeover (DV 10.111).
- **Result:** SAME / DIFFERENT / UNSURE with the model's confidence; below 70 % → mismatch; 70–85 % → warn, staff confirm with a reason (DV 10.113, 10.114). Thresholds are re-tuned on specimen photos before go-live (§15 item 11).
- **What a mismatch does** at a return or payout: REQUIRED `ai.jewelMismatchAction` (10#9) — held until a person reviews (OH for returns; Compliance then an MD for duplicates) / warning only, staff decide. While unset, a mismatch is **held for review** (§15 item 3). A held return goes to an MD if the reviewer has not decided within 30 minutes while the customer waits (DV 10.115). AI never releases: the hand-back is always done by staff on the 3b / Stage 4 screens.
- **Custody hand-overs:** a photo mismatch within weight tolerance is a warning; the receiver decides, the OH is told (DV 10.119); a weight mismatch still freezes (Stage 4, unchanged).
- **Customer confirmation at return:** the customer confirms on screen, with the pledge photos shown, that the jewels returned match (DV 10.118) — a signature on the staff device now; OTP when Stage 11 is live.
- **Duplicates:** the same-looking jewel under another customer above 90 % similarity is flagged to Compliance (DV 10.120), searched across open loans and loans closed in the last 3 years of every concern and branch (DV 10.121). Candidates come from Stage 4's duplicate hook (photo hash, category, weight) and only the closest candidates are compared by AI (§15 item 10).
- Existing loans without photos are photographed at the next visit and in locker audits (DV 10.124); photos kept 8 years after closure (DV 10.125, retention under Stage 8); real MMGC photos are not used to tune the match (DV 10.126).

### 2.6 Voice to case (PDF §15 row 5)
"A runner or field staff member speaks an update; it becomes a written case note with amounts and next steps."
- All staff (DV 10.127); Tamil, English or mixed (DV 10.128); up to 2 minutes (DV 10.130); attached to a customer, loan, request, takeover, follow-up, pledge or custody hand-over (DV 10.133); staff's own updates only, never recording a customer (DV 10.137).
- Speech → text through `SpeechToText` (browser adapter on the phone); text → structured note by AI (summary, amounts, dates, next steps); the note is saved in English with the original Tamil text (DV 10.129).
- **Amounts and dates are checked by the speaker** before saving (DV 10.132); a promise to pay becomes a Stage 6 promise and follow-up only after the speaker confirms amount and date (DV 10.134).
- A saved note is never edited; corrections are a new note (DV 10.135). The recording is kept 30 days after confirmation, then deleted (DV 10.136).
- **Weak network:** the phone records and queues; the note shows "waiting to convert" (DV 10.131). With the browser adapter conversion needs the speaker online, so a queued recording is played back and dictated or typed when the network returns; automatic later conversion needs the server adapter (open item, §15 item 9).
- Stage 6's Log dialog and Stage 4's field app get a microphone button (Stage 6 dropped its own voice typing for this helper).

### 2.7 Morning brief (PDF §15 row 6, §1, §16.1)
"A short summary for the MDs and OH each morning: what changed yesterday, money at risk, risk bands, stuck cases. Every figure is checked against the data before it is sent."
- **Contents:** what changed yesterday, money at risk (Stage 5), risk bands (Stage 6 `ltv.bands`), stuck cases (workflow SLA), plus cash and bank position, collections vs due, gold rate change, approvals waiting, pledges due this week, gold frozen or in transit (DV 10.143) and Stage 8's accounts figures (DV 8.344 via `registerBriefFigure`). Each compared with yesterday and month-to-date vs last month (DV 10.144).
- **Red lines:** money at risk up more than 10 % on yesterday or above ₹10,00,000 (DV 10.145); a stuck case more than 1 day beyond its time limit (DV 10.146); idle cash and bank not needed in the next 7 days above ₹5,00,000 (DV 10.147).
- **Verification:** figures come only from registered sources; AI writes around figure placeholders; the verifier refuses any line with a number not equal to a source figure; a figure whose source fails is left out and marked (DV 10.148).
- One phone screen (about 10 lines), each line opening the cases behind it (DV 10.151); English (DV 10.150); totals plus each concern (DV 10.149).
- **When and to whom:** ready 7:30 am on working days, Monday's covering the weekend (DV 10.140, 10.141), in the app (DV 10.142); weekly (Monday) and monthly (1st) summaries (DV 10.153). **Recipients** are REQUIRED `ai.morningBrief.recipients` (10#10): MDs and the OH / also department heads for their own department / named people; while unset the brief is prepared but not delivered and the MD has an item (§15 item 5). Any MD may change the contents (DV 10.152). WhatsApp delivery is Stage 11 (DV 11.206).

### 2.8 Ask MMGC-360 (PDF §15 row 7, §1)
"Plain-English questions answered from live data, within the asker's permissions — 'Which takeovers are still waiting at Indusind Bank?'"
- **How:** the question goes to Claude with a fixed catalogue of read tools (list customers / loans / requests / takeovers by status and lender, overdue lists, gold position, treasury view, pledges, collection results, rule book, …). Each tool calls the existing read service **with the asker's actor**, so permissions, branch scope and masking are the screens' own. Tool results are masked (names → tokens, identity numbers never present) before they reach the model; the answer's tokens are replaced with names inside MMGC-360 (DV 10.026).
- **Answers** show the figures and records used, with links (DV 10.158); "I don't know — ask …" when not confident (DV 10.159); also "how do I…" and policy questions from the configured rule book (PDF §19.2 "A written rule book covering every scheme, rate and approval policy as configured"; DV 10.155).
- **Never:** staff salaries, staff-behaviour signals or permission settings, even for people who may see them elsewhere (DV 10.156); full Aadhaar, PAN or account numbers (DV 10.157 — a reveal stays a separate recorded action); actions — it may prepare a draft the person completes on the normal screen (DV 10.160).
- Lists may be exported to Excel by people who can export that list on its own screen (DV 10.161).
- **Who:** MDs, the OH and department heads first; everyone within their permissions 4 weeks after go-live (DV 10.154). 50 questions a day per person, MDs unlimited (DV 10.162). MDs may view all questions (DV 10.163). Ask in Tamil, English or mixed, answers in English (DV 10.164); by voice too (DV 10.165).

### 2.9 Risk signals (PDF §15 row 8, §13.3, §16.3 "fraud signals")
"Highlights customers likely to fall overdue and unusual patterns such as reused payment proofs or custody moves at odd hours." Off until `ai.riskSignals` is set (§1).
- **Likely to fall overdue:** a transparent score from past delays, broken promises, risk band, recent gold-rate fall, loan age, amount due and number of loans (DV 10.168), each factor shown; customers appear in a "call early" list for Collection 7 days before the due date (DV 10.167, 10.169). AI only words the reason; the score is code (§15 item 12).
- **Unusual patterns (rules):** custody moves, approvals and payments at odd hours — before 8 am, after 8 pm, Sundays and holidays (DV 10.170, 10.171); unrelated customers sharing a phone or bank account, unless Compliance has linked them as related (DV 10.173, 10.174); amounts within 5 % of an approval or auto-approval limit 3 times in 30 days (DV 10.176); more than 3 top-ups in 90 days (DV 10.177); reused payment proofs (§2.2). Cash just under the legal limits is Stage 8's structuring flag (DV 8.227) — read, not rebuilt.
- **Staff signals (own switch, MDs only — DV 10.184):** customer details matching a staff member's (DV 10.175); heavy reveal use (DV 10.178); many back-dated entries (DV 10.179); handling a relative's loan (DV 10.180); purity often higher than later re-tests (DV 10.181); one staff member handling 70 % of a customer's cases over 6 months (DV 10.182).
- **Routing:** overdue → Collection; document and payment fraud → Compliance; staff and custody → MDs (DV 10.185). Counter staff see only a neutral "check with Compliance" mark (DV 10.186). Looked at within 24 working hours, then the OH (DV 10.187); dismissed by the recipient with a reason (DV 10.188); monthly dismissed list to MDs (DV 10.189); kept 8 years (DV 10.190).

### 2.10 Spend, availability and switches
- Usage and estimated cost per helper, per staff member and per month (from `ai_calls`). Spend alert and pause: REQUIRED `ai.spend` (10#11) — alert at ₹X a month; pause all helpers except document reading at ₹Y; or no limit. While unset there is no pause, the tile shows "No limit set" and the MD has a daily item (§15 item 6).
- Helper switches (`ai.helpers`), quiet trial for a helper switched on later (DV 10.006: 14 days, results to the OH and one MD — 0 days at go-live per the PO, §15 item 2).

## 3. Data model (Stage 10 contracts; provisional migrations 0043 DDL / 0044 guards / 0045 integration reserved)

**Enums (grow only):** `ai_purpose` + DOCUMENT_CLASSIFY, CROSS_CHECK, COPILOT_SUMMARY, PROOF_CHECK, PHOTO_MATCH, VOICE_NOTE, MORNING_BRIEF, ASK, RISK_SIGNAL · `ai_helper` DOCUMENT_READER, CROSS_CHECK, COPILOT, PHOTO_MATCH, VOICE_NOTES, MORNING_BRIEF, ASK, RISK_SIGNALS · `ai_decision` CONFIRMED, CORRECTED, DISMISSED, EXPIRED · `copilot_finding_kind` STOP, WARN · `photo_match_result` SAME, DIFFERENT, UNSURE · `photo_match_moment` RETURN, HANDOVER, AUDIT, PLEDGE_RETURN, TAKEOVER_RECEIPT, DUPLICATE_SCAN · `risk_signal_kind` (one per §2.9 row) · `voice_note_status` RECORDED, TRANSCRIBED, DRAFTED, CONFIRMED, DISCARDED · `document_type` + VOTER_ID, DRIVING_LICENCE, PASSPORT (others are added by their own stages; `ADD VALUE IF NOT EXISTS`).

| Table / change | Purpose / key guards |
|---|---|
| `ai_calls` + `helper`, `cost_paise` (estimated from tokens), `staff_id` | append-only as today; never the prompt or answer |
| `ai_suggestions` | append-only: helper, subject type + id, ai_call id, input hash, summary (no PII), created at, expires at |
| `ai_suggestion_payloads` | the full suggestion (fields, text) encrypted with the vault key; **deleted only by the purge job role after 30 days** (DV 10.035) — the one documented exception to append-only, same pattern as Stage 2's import-row purge |
| `ai_suggestion_decisions` | append-only: suggestion, decision, decided_by staff (NOT NULL; the system actor is refused by trigger), corrections (field → kept / corrected, AI value kept in the payload), reason |
| `ai_field_outcomes` | append-only, no values: helper, document type, field, confidence bucket, kept / corrected — feeds the accuracy report and the 20 % pause |
| `ai_type_pauses` | document type paused by the accuracy rule; resumed_by MD (≠ system) |
| `customers` + `ai_opt_out`, `ai_opt_out_at`, `ai_opt_out_by` | DV 10.030; set together (CHECK) |
| `doc_cross_checks` | per party (customer / investor / IPM member / nominee / heir) run: documents compared, result hash |
| `doc_mismatches` | party, field, document A / B ids, values shown masked, status OPEN → CLEARED (Compliance, reason) / ESCALATED; `cleared_by` ≠ the uploader of either document |
| `doc_mismatch_clearances` | append-only remembered pair (party, field, value-pair hash) until a new document changes it |
| `copilot_checks` | key, request types, kind, source BUILT_IN / RETURNED_CASE, status PROPOSED → APPROVED (MD) / RETIRED; RETURNED_CASE active only when `approved_by` is an MD |
| `copilot_reviews` | append-only per request round: findings jsonb (check key, kind, facts), suggestion id of the AI summary |
| `copilot_overrides` | append-only: review, finding, reason, staff; a STOP finding can never have an override (trigger) |
| `jewel_photo_matches` | append-only: jewel / lot, moment, reference photo ids, new photo ids, result, confidence bps, outcome PASS / WARN / HOLD, suggestion id |
| `photo_match_reviews` | append-only: match, reviewer (role per setting), decision ACCEPT_SAME / CONFIRM_MISMATCH, reason, escalated_to_md_at |
| `jewel_duplicate_flags` | jewel, other jewel, similarity bps, status OPEN → CLEARED / CONFIRMED (Compliance, then MD when confirmed) |
| `customer_return_confirmations` | closing / part-release request, customer signature file, photos shown, at |
| `voice_notes` | staff, subject type + id, audio file key (null after 30 days), language, status forward only, transcript (encrypted), English note, confirmed note id |
| `morning_briefs` | append-only: business date, kind DAILY / WEEKLY / MONTHLY, figures jsonb (source key, value, verified), text, dropped lines, recipients, delivered at |
| `ask_queries` | staff, question (encrypted, purged after 30 days with payloads), tools called (names + record refs), answer suggestion id, refused reason, cost |
| `risk_signals` | kind, subject type + id, facts jsonb (factor values), score, routed role, status OPEN → REVIEWED / DISMISSED (reason) / ACTIONED, due at, kept 8 years |
| `customer_relations` | customer A, customer B, relation, approved_by Compliance (≠ requester) |

Grants: no UPDATE / DELETE for the app user on append-only tables (catalogue-derived 42501 test); the purge role may DELETE only from `ai_suggestion_payloads`, `ask_queries.question` (set null) and `voice_notes.audio_file_key` (set null), through the purge job.

## 4. Flows

1. **Read a document:** upload / photo → quality check (retake) → classify (or staff choose) → mask numbers not needed → read → suggestion → screen with red / blank / retype rules → person confirms each field → the owning stage's save (Stage 2, 5, 7, 8, 9) with the decision row; AI's values kept for the accuracy report.
2. **Cross-check:** a confirmed document or edited detail → rule comparison → mismatch → Compliance item (2 working hours → OH) → cleared with reason / confirmed; new loans follow `kyc.mismatchAction`.
3. **Copilot:** staff press Submit → built-in checks + AI summary → STOP: fix first; WARN: submit with a reason → approver sees findings and reasons.
4. **Return of gold:** staff photograph the jewels at hand-back → photo match against appraisal photos → PASS / WARN (reason) / HOLD (per `ai.jewelMismatchAction`) → reviewer decides (30 min → MD) → customer confirms on screen → staff complete the hand-back on the 3b screen.
5. **Voice:** record → speech to text → structured draft → speaker checks amounts and dates → confirmed note saved; promise created through Stage 6 after confirmation.
6. **Morning brief:** 07:00 figures computed → AI words → verifier → 07:30 delivered to the set recipients.
7. **Ask:** question → tools run as the asker → masked results → answer with records → names restored → shown with links; refused topics answered with a refusal.
8. **Signals:** nightly rules and score → routed items → reviewed / dismissed with reason.

## 5. Screens (no new nav section; AI appears inside existing screens, marked "AI")

- Reader panel (shared component) on every upload screen: fields with confidence colour, retype boxes, "AI was wrong" button, retake prompt, "type by hand" when slow or limited.
- `/compliance/mismatches` (list, side panel with both documents side by side, clear / confirm with reason) and the Customer 360 Documents tab mark.
- Copilot panel in every request's submit step and in the approval summary (findings, reasons, past requests).
- Photo-match panel in the 3b hand-back and Stage 4 hand-over / audit screens (reference and new photos side by side, result, review); `/compliance/duplicate-jewels`.
- Microphone button on the Stage 6 Log dialog, customer notes, requests, field app; `/voice-notes` (my drafts, waiting to convert).
- `/brief` (today's brief, each line opening its cases; weekly, monthly; history).
- Ask box in the app header (and `/ask` full page on phones): answer, records used, "export" where allowed; `/ask/history` (own; MDs all).
- `/signals` (by routing; call-early list for Collection; staff signals for MDs only).
- `/settings/ai` (helpers, REQUIRED keys, DV keys), `/ai/usage` (spend, limits, accuracy report, paused types), `/ai/logs` (MDs, Compliance, IT Admin).
- Dashboard tiles (Stage 6 `/dashboard`): open mismatches, held returns, AI spend this month, signals open.

## 6. Permissions (role lists are proposals the controller confirms)

| Permission | Roles |
|---|---|
| `ai.settings` | MD (one MD alone; DV 10.003) |
| `ai.reader.use` | OPERATIONS, COMPLIANCE, ACCOUNTS, BANKER (DV 10.039); every staff member for their own Stage 9 expense bill |
| `ai.usage.view` | MD, OH, IT_ADMIN |
| `ai.logs.view` | MD, COMPLIANCE, IT_ADMIN (DV 10.036) |
| `ai.typePause.resume` | MD (DV 10.020) |
| `kyc.mismatch.review` | COMPLIANCE |
| `customer.relations.approve` | COMPLIANCE (DV 10.174) |
| `copilot.checks.approve` | MD (DV 10.106) |
| `photoMatch.review.return` | OH (then MD after 30 min) |
| `photoMatch.review.duplicate` | COMPLIANCE, then MD to confirm |
| `voice.use` | all staff (DV 10.127) |
| `brief.view` | per `ai.morningBrief.recipients`; `brief.configure`: MD (DV 10.152) |
| `ask.use` | MD, OH, department heads from go-live; all staff 4 weeks after go-live (DV 10.154) |
| `ask.viewAll` | MD (DV 10.163) |
| `signals.view.customer` | COLLECTION (overdue), COMPLIANCE (fraud), MD |
| `signals.view.staff` | MD only (DV 10.184) |
| `signals.dismiss` | the routed role, with a reason (DV 10.188) |

Two-person rules (service + DB): a decision on a suggestion is always by a named staff member; a mismatch cleared by Compliance ≠ the uploader; a returned-case check approved by an MD ≠ the OH who proposed it; a customer relation approved by Compliance ≠ the requester; a held return reviewed by someone other than the staff member doing the hand-back.

## 7. Settings

| Key | Shape | Kind | Source | While unset |
|---|---|---|---|---|
| `ai.helpers` | `{ documentReader, crossCheck, copilot, morningBrief, jewelPhotoMatch, voiceNotes, ask: boolean }` | seeded **on** by PO decision | PO stage10 item 4, 10#5, DV 10.003–10.004 | — |
| `ai.riskSignals` | `{ enabled: boolean, staffSignals: boolean }` | REQUIRED | PDF §15, 10#5 ("risk signals") | no signals computed; MD item |
| `ai.faceMatch` | `FLAG_ONLY \| OFF` | REQUIRED (lawyer) | 10#2 | face match not run |
| `kyc.mismatchAction` | `{ action: BLOCK_UNTIL_CLEARED \| WARN_COMPLIANCE_REVIEWS, mdAbovePaise?: bigint }` | REQUIRED | 10#8 | new loan requests for a customer with an open mismatch refused with the message |
| `ai.jewelMismatchAction` | `{ action: HOLD_FOR_REVIEW \| WARN_ONLY }` (reviewers: OH for returns; Compliance then MD for duplicates) | REQUIRED | 10#9 | a mismatch is held for review |
| `ai.morningBrief.recipients` | `{ mode: MDS_AND_OH \| PLUS_DEPT_HEADS_OWN_DEPT \| NAMED, staffIds? }` | REQUIRED | 10#10 | brief prepared, not delivered; MD item |
| `ai.spend` | `{ alertAtPaise?: bigint, pauseExceptReadingAtPaise?: bigint, noLimit: boolean }` | REQUIRED | 10#11 | no pause; "No limit set"; daily MD item |
| `payments.screenshotCredit`, `payouts.accountRule` | (Stage 8 keys) | REQUIRED in Stage 8 | 10#6, 10#7 | as Stage 8 |
| `ai.trial` | days per helper switched on after go-live (0 at go-live), viewers OH + one MD | DV default 10.006 (0 at go-live per PO) | — | — |
| `ai.availability` | manual offer after 20 s, staff choose type / queue, alert after 15 min to IT Admin + OH | DV default 10.007–10.009 | — | — |
| `ai.readLimits` | 30 / hour, 150 / day, exempt none, refuse until next hour + tell OH | DV default 10.010–10.013 | — | — |
| `ai.accuracy` | monthly report to MDs + OH, pause type above 20 % corrected | DV default 10.018–10.021 | — | — |
| `ai.privacy` | brief / ask / signals send loan numbers and amounts only; cover unneeded numbers; "no AI" customers typed by hand | DV default 10.026, 10.027, 10.030 | — | — |
| `ai.logRetention` | full answer 30 days; summaries 8 years | DV default 10.034, 10.035 | — | — |
| `ai.reader` | documents read, red < 90 %, blank < 60 %, retype amounts and references, retype bank account number, handwritten on, Tamil + English, split receipts, retake, type-ask < 90 %, proof older than 3 days flagged, edit-look flag only | DV default 10.038–10.058, 10.062–10.065 | — | — |
| `ai.crossCheck` | fields, name similarity 85 %, Tamil transliteration, year-only DOB, PIN-code address, Compliance 2 working hours, remember clearances, imported at next visit, other parties | DV default 10.068–10.075, 10.082–10.086 | — | — |
| `ai.copilot` | request types all, thresholds of §2.4 | DV default 10.087–10.107 | — | — |
| `ai.photoMatch` | photos 2 + group, moments, hold < 70 %, warn 70–85 %, review 30 min, customer confirm, duplicate > 90 %, search 3 years, candidate limit 20 | DV default 10.108–10.126 (candidate limit: §15 item 10) | — | — |
| `ai.voice` | staff all, languages, 2 min, English + Tamil, confirm amounts and dates, keep recording 30 days, transcriber BROWSER | DV default 10.127–10.137 (transcriber: §15 item 9) | — | — |
| `ai.morningBrief` | 07:30, working days, in app, extra items, comparisons, red lines, verifier rule, per concern, English, ~10 lines, weekly + monthly | DV default 10.140–10.153 | — | — |
| `ai.ask` | phase-2 date (go-live + 4 weeks), topics, refusals, 50 / day (MDs unlimited), language, voice | DV default 10.154–10.165 | — | — |
| `ai.riskSignalRules` | overdue factors + equal weights, call-early 7 days, odd hours, shared details, near-limit 5 % × 3 in 30 days, top-ups 3 in 90 days, staff-signal thresholds, routing, 24 working hours, keep 8 years | DV default 10.167–10.190 (weights: §15 item 12) | — | — |

Settings page **AI** groups these; every REQUIRED key raises `ai.settingsMissing` (one item per key, closed when saved). One MD saves alone; the change is live at once and audited (PO 2 Dec); all MDs and the OH are told of helper switches (DV 10.004).

## 8. Action items and alerts

`ai.settingsMissing` · `ai.unavailable` (IT Admin, OH) · `ai.readLimitReached` (OH) · `ai.typePaused` (MD) · `ai.accuracyReport` (monthly) · `ai.spendAlert` / `ai.spendPaused` / `ai.spendNoLimit` (MD) · `kyc.mismatchToReview` (Compliance; OH after 2 working hours) · `customer.relationToApprove` · `copilot.checkProposed` (MD) · `copilot.overridesMonthly` (MDs) · `photoMatch.heldReturn` (OH; MD after 30 min) · `photoMatch.handoverWarning` (OH) · `photoMatch.duplicate` (Compliance → MD) · `voice.waitingToConvert` (the speaker) · `brief.ready` (recipients) · `brief.figureFailed` (IT Admin) · `signals.callEarly` (Collection) · `signals.toReview` (routed role; OH after 24 working hours) · `signals.dismissedMonthly` (MDs). All in-app pop-ups and My actions (PO "reminder pop-ups"); WhatsApp copies are Stage 11.

## 9. Worker jobs (IST; cadences are operational)

`ai-payload-purge` 03:40 daily · `ai-availability-watch` every 5 min · `ai-spend-watch` hourly · `ai-accuracy-monthly` 1st 07:00 · `cross-check-escalate` every 15 min, 09:00–19:00 · `photo-review-escalate` every 2 min · `duplicate-jewel-scan` 01:45 daily (jewels photographed that day) · `voice-audio-purge` 03:50 daily · `morning-brief` 07:00 (compose + verify) and 07:30 (deliver) on working days · `brief-weekly` Monday 07:35 · `brief-monthly` 1st 07:40 · `risk-signals-nightly` 02:30 · `call-early-list` 06:00 · `signals-escalate` hourly. AI calls never run inside a database transaction (I6: outside the transaction or through an outbox row).

## 10. Documents (wording by DigitalVetri, Tamil and English versions kept separate, the MD approves; "DRAFT wording" until approved)

AI writes no customer papers and sends no customer messages. Stage 10 adds: the **customer return confirmation** line ("The jewels returned to me are the jewels I pledged", with the pledge photos) shown on the hand-back screen and printed on the 3b closure / part-release slip; internal Excel / PDF reports — monthly AI accuracy report, copilot override list, dismissed-signals list, morning brief history. All through the `document_jobs` outbox.

## 11. Reports and dashboard tiles

AI usage and spend by helper / staff / month; accuracy by helper and document type (kept vs corrected); open and cleared mismatches with time to clear; copilot findings and overrides by request type; photo matches by moment and outcome, held returns and review times, duplicate flags; voice notes by staff; brief history with dropped lines; Ask questions (own; MDs all) with refusals; signals by kind, routed role, outcome and time to review. Excel export for each (audited, by permission). Tiles on Stage 6's `/dashboard`.

## 12. Gate — "Every AI output is confirmed by a person; nothing is auto-approved"

1. **Boundary test:** `@mmgc/ai-helpers` imports no write, approve, pay, post or release service (payouts, `decideStep`, ledger `post`, custody hand-over / release, payments, message sending) — a dependency test over the package's import graph plus an ESLint boundary rule; CI fails on a new import.
2. **Database:** every record saved from a suggestion names the suggestion and a decision by a staff member; the decision trigger refuses the system actor; a STOP copilot finding cannot be overridden; a RETURNED_CASE check is inactive until an MD approves.
3. **Every helper path** (reader, cross-check, copilot, photo match, voice, brief, Ask, signals) has a test that the save refuses without a person's confirmation and an E2E showing the "AI" mark until confirmed.
4. **Privacy:** property tests with generated Aadhaar, PAN, account, phone numbers and names — none appears in any request built for the brief, Ask or signals; the Aadhaar QR path never calls AI; unneeded numbers are covered in document images.
5. **Brief verifier:** a wrong number injected by the fake provider drops the line and marks it; a failed source leaves the figure out.
6. **Ask permissions:** the same question by two roles returns only what each may see on its screens; refused topics refused; no full identity numbers ever.
7. **Limits, spend, availability:** read limits, spend pause, 20 s fallback and 15 min alert tested with a fixed clock.
8. **Accuracy evidence:** reader and photo-match results on DigitalVetri specimen documents and photos (and MMGC's samples when S10-Q1 arrives), reported field by field — evidence for the PO, not an automatic threshold.
9. All tests use `FakeAiProvider` (the real API is never called in CI); typecheck, lint, all tests, web build, CI green; E2E journey at 6 viewports with axe (no serious / critical).

## 13. Out of scope / later stages

Any automatic approval, payout, posting or release by AI (never); AI-sent customer messages (Stage 11 sends MD-approved templates; AI only drafts for staff); WhatsApp delivery of the brief and alerts (Stage 11); server speech-to-text vendor (open item for the PO); face recognition of staff (no lawyer view; Stage 9 selfies are spot-checked by HR); training or tuning on real MMGC photos (DV 10.126: no); a credit decision from the overdue score (it only orders the call-early list); SMS.

## 14. Depends on MMGC's answers

| Question | What may change | Built as |
|---|---|---|
| S10-Q1 sample papers (lender receipts, passbooks / cheques, pledge receipts and release slips, payment screenshots, voice updates, what MDs read each morning, procedures, past fraud cases; who keeps procedures up to date) | reader accuracy, photo-match thresholds, brief contents, copilot checks, rule-book source | test fixtures and the accuracy evidence only; no schema change |
| Lawyer: face match (10#2) | face match runs or not | `ai.faceMatch` |
| S8-Q11 high-risk KYC rule | which customers the cross-check flags first | read from Stage 8 `kyc.riskRule` |
| Stage 8 10#6, 10#7 | screenshot credit, payout account types | Stage 8 keys |

No answer requires a schema change.

## 15. Decided overnight — for the PO to check

1. Risk signals are built (PDF §15) but off until an MD switches them on; staff-behaviour signals have their own switch — `ai.riskSignals`.
2. The seven helpers are on at go-live (PO); DV 10.006's 14-day quiet trial is not applied at go-live, only to a helper switched on later — `ai.helpers`, `ai.trial`.
3. While `ai.jewelMismatchAction` is unset, a photo mismatch at a return is held for review (the stricter option) — `ai.jewelMismatchAction`.
4. While `kyc.mismatchAction` is unset, a new loan request for a customer with an open document mismatch is refused with the message — `kyc.mismatchAction`.
5. The morning brief is prepared but not delivered until recipients are set — `ai.morningBrief.recipients`.
6. While `ai.spend` is unset AI keeps running (PO: helpers at start), shown "No limit set" with a daily MD item — `ai.spend`.
7. Face match is not run until the lawyer-backed setting is saved — `ai.faceMatch`.
8. Copilot STOPs are deterministic data rules only; anything AI writes is a warning — `ai.copilot`.
9. Voice: on-phone browser speech recognition; offline recordings are played back and dictated / typed later; a server transcription vendor is an open item for the PO — `ai.voice.transcriber`.
10. Duplicate-jewel search compares only the closest candidates from Stage 4's photo hash, category and weight (20 by default) — `ai.photoMatch.candidateLimit`.
11. Photo-match "scores" are the model's stated confidence; DV 10.113 / 10.114 thresholds are re-tuned on specimen photos before go-live — `ai.photoMatch`.
12. "Likely to fall overdue" is a transparent score over DV 10.168's factors with equal weights; AI only words the reason — `ai.riskSignalRules`.
13. Brief figures are computed by code; AI writes the sentences; a verifier drops any line whose number is not a source figure — `ai.morningBrief`.
14. Ask MMGC-360 works only through read tools run as the asker; no AI-written SQL; names replaced by tokens before sending — `ai.ask`.
15. Full AI answers live 30 days in a purgeable payload table (the one exception to append-only, like Stage 2's import-row purge) — `ai.logRetention`.
16. The customer "no AI" mark is a new customer column — `ai.privacy`.
17. Customer confirmation at gold return is a signature on the staff device until Stage 11 adds OTP — `ai.photoMatch`.
18. The model per helper is build configuration, not an MD setting; changing provider needs an MD and the lawyer (DV 10.037) — engineering.
19. One schema list (`@mmgc/ai` `DOCUMENT_SCHEMAS`); Stage 5, 7, 8 and 9 readers move onto Reader v2 at integration — engineering.
20. Cross-document comparison is code (normalisation, similarity, rules); AI helps only with reading and Tamil transliteration — `ai.crossCheck`.
