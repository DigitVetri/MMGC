# Stage 6 — Collection engine & live gold value — Design

- **Date:** 28 Nov 2026 · **Status:** draft for DigitalVetri review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (stage 6)
- **Primary source:** proposal PDF §9.1 (live gold value, revaluation, risk bands, stress test, rise opportunities), §10.1 (collection cycle, 8 steps), §10.2 (no interest leakage), §5.1 (dashboard). Collections Desk demo layout reused for the collector screen (user decision) — the PDF governs behaviour.
- **Depends on:** Stage 2 (customers, imported loans, phones, preferred language), Stage 3a (interest engine, workflow engine, ledger), Stage 3b (payment posting, top-up). Stage 4 supplies gold-lot weights for native loans; imported loans use weights from the GOLD MASTERSHEET import.

## 1. Decisions (28 Nov 2026)

| Topic | Decision |
|---|---|
| Risk bands | **PDF bands**: Safe, 85 %, 90 %, 95 % — thresholds MD-editable (replace Stage 1's demo-derived `ltv.bands`; settings migration keeps history). Moving up a band → collection task; top band → OH + MD alert. |
| UPI | **Plain UPI QR/link now** — `upi://pay?pa=<MMGC VPA>&pn=<company>&am=<amount>&tn=<loan no>&tr=<ref>`; VPA a settings key (unset → QR hidden with a hint). Staff post the payment with its UTR. Razorpay replaces this in Stage 11. |
| Reminders | **Daily "to send" queue**: worker builds reminders at the configured offsets (default per PDF: 3 days before and on the due date — MD-editable), exact amount from the interest engine, template in the customer's language (Tamil/English); staff tap → `wa.me` opens prefilled → marked sent. Stage 11 swaps in the WhatsApp API. |
| Collector UI | **Reuse the demo's layout** (queue tabs broken / promised today / due / overdue / upcoming / done + Log dialog) plus PDF extras. F1–F4 apply. |

## 2. Scope

### 2.1 Daily revaluation (PDF §9.1)
On gold-rate approval (event) and nightly: revalue every live gold loan — value = net mg by purity × approved rate; LTV = outstanding (principal + accrued interest, configurable) ÷ value. Store a revaluation snapshot per loan per rate version (append-only, rebuildable). Band change → `customer_events` + collection task; top band → My actions alert to OH + MDs. Customer-level worst LTV for the 360 and lists.

### 2.2 Collector's daily list (PDF §10.1 step 5)
Built each morning (and live): per collector (loan follow-by/support staff; unassigned pool for managers), sorted by a risk score (amount due, days overdue, LTV — weights MD-editable). Queue tabs: **Broken promises · Promised today · Due · Overdue · Upcoming · Done today**. Grouped per customer (all of a customer's loans together), type filter, staff filter, months-due and pending-principal filters, LTV band filter, search; running # + S.No (F1); back keeps place (F2); side panel → Customer 360 (F3/F4). Phone: cards, one-thumb actions.

### 2.3 Log dialog (PDF §10.1 steps 5–6)
One-tap **Call** (tel:) and **WhatsApp** (wa.me, prefilled) — the Log dialog auto-opens on return. Fields: channel, outcome (paid / promised / no answer / switched off / wrong number / refused / call back / visited / other — list MD-editable), scope (customer or specific loans), promise date + time chips + amount, next follow-up, note (voice typing en-IN / ta-IN via the browser's speech API). "Paid" hands over to 3b payment posting (payment split interest-first per scheme allocation, adjustments between loans) — never posts money from the dialog itself.

### 2.4 Promises (PDF §10.1 step 6)
Promise → follow-up at that date/time. Kept when payments ≥ promised amount by the deadline (+ grace hours setting); otherwise **broken** → Broken queue + escalation (collector → department head → OH via the 3a workflow SLA ladder). Promise history per customer.

### 2.5 Reminders queue (PDF §10.1 step 2–3) — per decisions above; also includes the per-loan UPI QR on receipts (3b receipt PDF gains the QR).

### 2.6 Margin calls (PDF §10.1 step 7)
Loans crossing the top band (or MD-set margin-call band) → margin-call case: required part payment or extra gold (computed to bring LTV back to a target band), notice PDF (branded, Tamil/English) + wa.me message, deadline, outcome tracking, escalation.

### 2.7 Recovery (PDF §10.1 step 8)
Configurable recovery process (steps, notice templates, waiting periods — **set by MMGC's legal advisors; no defaults assumed**): notices → valuation → MD approval → sale of gold → surplus returned to customer (ledger postings) → closure. Every step audited; sale needs MD approval via the workflow engine.

### 2.8 No interest leakage (PDF §10.2)
Minimum-day and penal interest always system-computed (3a engine). **Waivers**: request with reason → approval chain (workflow) → posted as a waiver loan event + ledger entry; monthly waiver report. **Overdue ageing** 0–30 / 31–60 / 61–90 / 90+ days (amounts + counts, by concern/type/collector). **Collector performance**: collected vs due, promises kept %, average days to collect, follow-ups logged, by day/week/month; Excel exports.

### 2.9 Gold value tools (PDF §9.1)
"What if gold falls" stress test (MD dashboard slider: 5 / 10 / 15 % or custom) → loans that would breach, margin needed, pledge effect (pledge numbers once Stage 7 exists). "Gold rises" opportunity list → top-up candidates (3b top-up journey).

### 2.10 Permissions
`collection.view.own`, `collection.view.all` (managers), `collection.log`, `collection.assign`, `reminders.send`, `marginCall.manage`, `recovery.manage`, `waiver.request`, `waiver.approve` (via chain), `collection.reports`.

## 3. Build tracks (after a contracts task)
**A** Revaluation + bands + alerts · **B** Collector list + queues + filters (server-side paging/sort) · **C** Log dialog + promises + escalation · **D** Reminders queue + UPI QR/link + templates · **E** Margin calls + recovery process · **F** Waivers + ageing + collector performance + exports + stress test/opportunities · **G** Integration (E2E at 6 viewports + axe, whole-stage review).

## 4. Gate
Parity with the demo's collector features + F1–F4 (checklist test), revaluation property tests (band transitions, idempotent per rate version), promise kept/broken edge cases (time zones IST, grace hours), reminder amounts equal the interest engine's figure to the paisa, all green in CI.
