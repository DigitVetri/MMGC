# Client feedback on the Collections Desk demo — 27 Nov 2026

Source: two WhatsApp videos from MMGC (Tamil/English), recorded while using the
Collections Desk demo DigitalVetri gave them. Transcribed + translated with Whisper
and cross-checked against video frames. **Every item must be fixed in MMGC-360.**

## Video 1 (8:31 PM) — All loans list

### F1. Running row number in filtered/sorted views
- **What he did:** All loans → sorted "highest LTV first".
- **Problem:** the S.No column still shows the MASTER serial (122, 96, 408…), so he can't
  tell "this is the 5th riskiest loan".
- **Ask:** an additional serial number for the current view (1, 2, 3…), keeping the
  master S.No as well.
- **MMGC-360:** every list/table shows a `#` running number for the current
  filter/sort, plus the customer's permanent S.No/CID as its own column.

### F2. "Back" must return to the same place
- **What he did:** opened Siva Auto from the list, checked the file, went back.
- **Problem:** the list reset to the top; he had to find his place again.
- **Ask:** when coming back, stay exactly where he was.
- **MMGC-360:** filters, sort and search live in the URL; scroll position restored on
  back; the row he opened is highlighted. Optionally open customer in a side panel so
  the list never unloads.

## Video 2 (9:11 PM) — Customer with many loans

### F3. Loan split-up by type on the customer page
- **Example:** SRINIVASAN GUARANTOR (CID0187) has **64 open loans**.
- **Ask:** "how many US (unsecured), how many GL (gold), how many bike and car" —
  a split-up at the top.
- **MMGC-360:** customer header shows a summary table per type (count, principal,
  pending principal, pending interest, due now, closing) with a total row — same as
  the sheet's subtotal rows ("G:4 U:2").

### F4. Excel-like compact loans table instead of long card scrolling
- **Problem:** with 64 loans shown as big cards, "we have to scroll and go big".
- **Ask:** "if we can bring something like Excel, it will be helpful" — he then
  demonstrated searching CID0187 in the Google Sheet, where all loans sit as compact
  rows with subtotals per type.
- **MMGC-360:** customer page loans default to a dense, sortable, sticky-header table
  (sub head, type, principal, int/EMI, ROI, loan date, bill date, pending principal,
  pending interest, months, closing, due, LTV, last paid), grouped by type with
  subtotals; click a row to expand details/documents. Card view only on phones.
  Plus export-to-Excel for one customer.

## Other observations from the videos
- MMGC staff compare everything against their Google Sheets:
  - **"COLLECTION MASTER DATA"**: tabs MASTER, FOLLOW BY DHEEPAK, FINANCIAL YEAR DATA,
    FINDINGS, GOLD OPEN, UNSECURE OPEN.
  - **"GOLD MASTERSHEET"**: gross weight, net weight by purity (24K/22K/18K…), follow
    person, bill date, principal, etc.
  - These are the import sources for MMGC-360's one-time migration.
- Sheet columns seen: Type, Sub head, Principal, INT/EMI, Loan date, New bill date,
  Pending principal, Total value, Pending G.INT, O.I %, Last payment received date,
  Last payment received amount; subtotal rows like "G:4 U:2" with CLOSING.
- One customer can have many follow-up staff (CID0187 shows 9 "Follow:" tags).
- The browser had a tab named **"MMGC Approvals"** — likely MMGC's existing
  approvals software (the one the proposal says to keep the request types from).
