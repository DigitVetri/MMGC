# Stage 2 — Customers, KYC & Import — Design

- **Date:** 28 Nov 2026 · **Status:** approved by DigitalVetri (28 Nov 2026)
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (stage table row 2; §4.2 Customers; §4.4 import; §6 Customer side panel)
- **Primary source:** proposal PDF §8 (8.1 registration, 8.2 Customer 360, 8.3 Documents, 8.4 relationship tools), §15 AI, §17 security. **The PDF governs** where it differs from the Collections Desk demo or the client videos (those belong to another project; only parts carry over).
- **Carry-ins from Stage 1 review:** `docs/stage1-deferred-items.md` — the "Stage 2 first tasks" and "Before importing real data" sections are part of this stage.

## 1. Decisions (28 Nov 2026)

| Topic | Decision |
|---|---|
| Aadhaar storage | Encrypted **vault**. Records hold only the last 4 digits. Full number (only if staff type it — the Secure QR never carries it) lives encrypted in the vault, bound to the customer. Everyone sees `XXXX XXXX 1234`; **only Compliance can reveal**; every reveal is audited with a reason. |
| AI | Built now behind a provider interface, **off until `ANTHROPIC_API_KEY` is set**. Tests use a fake provider. Model: `claude-opus-5-5` for document reading, `claude-sonnet-5-5` for import column mapping. Every AI call is logged (purpose, model, tokens, outcome — never the payload). |
| AI privacy (import) | AI sees **headers + masked samples only** (names shortened to initials, digits of phone/Aadhaar/PAN/account → X, amounts and dates kept). Rule checks run locally on every row. |
| AI privacy (documents) | Document images go to AI only when the non-AI path failed (QR unreadable) or for PAN/passbook, and only when AI is switched on. Low-confidence fields are never saved silently — a person confirms every AI-read field. |
| Import scope | **Customers + loans** with one **opening-balance event** per loan (pending principal, pending interest, as-of date, last paid). Keeps CID, S.No, loan sub-head numbers. Staff name aliases merged. |
| Import source | **Upload .xlsx / .csv**. AI suggests the column mapping, a person confirms. Full issues report; nothing committed until an MD accepts it. Re-runnable on a fresh database (parallel run). |
| Build approach | **Contracts first, then parallel tracks** in git worktrees, each with its own review; integration + E2E + whole-stage review last. |

## 2. Scope

### 2.1 Registration (PDF 8.1)
1. Scan the **Aadhaar Secure QR** with the device camera (BarcodeDetector, zxing-wasm fallback), or upload a photo/PDF (QR located and decoded server-side).
2. Decode: big decimal → bytes → decompress → 0xFF-delimited fields; verify the **RSA-SHA256 signature** (last 256 bytes) with UIDAI's published public certificate (bundled, rotatable via config). Unsigned / bad-signature / old XML QR → "not verified" with a clear message; staff can still register as *unverified*, which shows as a risk flag.
3. Fill name, DOB, gender, care-of, address, pincode, photo (JPEG2000 → converted to JPEG/WebP server-side). Store the 4-digit reference prefix as `aadhaarLast4`.
4. **Mobile check:** typed mobile is hashed per the spec (SHA-256 repeated per the reference-id rule) and compared to the QR's mobile hash → "matches Aadhaar-linked mobile" / "does not match" / "not in QR".
5. QR unusable → **AI document reader** reads the printed card (when AI is on) and highlights uncertain fields; otherwise manual entry.
6. **PAN** and **passbook / cancelled cheque** captured as images; AI fills PAN, bank name, IFSC, account number; IFSC format check; names matched against the Aadhaar name (normalised fuzzy match, score shown).
7. **Duplicate warning** before save: same phone, same PAN hash, same (Aadhaar last 4 + DOB), or very similar name + DOB. Staff must tick "this is a different person" with a reason to proceed (audited).
8. CID assigned from a dedicated counter (`CID` + 4+ digits, continues after the highest imported CID).

### 2.2 KYC vault (PDF 8.1, 17)
- Separate table `kyc_secrets`: `customer_id`, `kind` (AADHAAR, PAN, BANK_ACCOUNT), ciphertext in format `v2` (AES-256-GCM with **associated data = customer id + kind**), `last4`, `lookup_hash` (HMAC-SHA256 with a separate `APP_LOOKUP_KEY`) for duplicate checks without decrypting.
- Masked display everywhere; `kyc.reveal` (COMPLIANCE only) shows the full value after a reason is typed; audit row `kyc.revealed` (never the value).
- Images of identity documents stored under the S3 `vault/` prefix with server-side encryption.

### 2.3 Documents (PDF 8.3)
- Categories: identity, address, financial, loan agreements, gold, takeover, pledge, payments. Types: AADHAAR, PAN, PASSBOOK, CHEQUE, PHOTO, VOTER_ID, DRIVING_LICENCE, PASSPORT, OTHER (+ later stages add theirs).
- Upload from desk/tablet camera/file. Recognised type suggested (AI when on; else staff choose).
- **Versions:** a new upload of the same type supersedes the old one; history kept.
- **Verification:** Compliance verifies or rejects with a reason. Only mismatches (name/DOB mismatch across documents) are queued to Compliance's My actions.
- **Expiry:** optional expiry date; alert into My actions 30 days before (worker job).
- **Checklist:** per customer and per request type (templates in settings); each item "with us / with customer / not marked" + who/when. WhatsApp request of missing items = `wa.me` prefilled link.
- **Audit pack:** Compliance downloads a zip of all a customer's documents with an index (PDF or CSV) — audited.

### 2.4 Customer 360 (PDF 8.2) — side panel over the customers list, ↑/↓ moves, expandable to full page, full page on phones
- **Overview:** outstanding, interest due (opening balances until Stage 3), worst LTV (placeholder until Stage 3/4 values exist), risk flags, missing documents.
- **Loans:** the plain loans list (one row per loan with its balance; PDF §8.2). *The type split (F3) and the grouped loans table with Excel export (F4) came from the client's videos for another project and were removed on 1 Dec 2026; the PDF alone governs.*
- **Documents** (2.3), **Notes** (pinned notes; @mention a colleague → My actions item), **Timeline** (append-only `customer_events`: registered, edited, document uploaded/verified, note, reveal, import).
- **Requests, Gold, Money** tabs present with "Available from Stage N" empty states.
- Edit details (audited before/after); phones list (primary, WhatsApp-capable, Aadhaar-matched flag); preferred language (Tamil/English) for messages; nominee.

### 2.5 Relationship tools (PDF 8.4)
- **Referral partners** (jeweller / agent): name, phone, type, commission rule placeholder (paid in Stage 8); customer links to its referrer.
- **Complaints register:** customer, category, description, owner, deadline, status (OPEN/IN_PROGRESS/RESOLVED/CLOSED), resolution; overdue → My actions.
- **Nominee:** name, relation, phone, DOB, address, share %.

### 2.6 Importer (spec §4.4)
1. MD or IT Admin uploads .xlsx/.csv (≤ 20 MB); the file is stored in S3 `imports/` (vault-encrypted), never committed to git.
2. **Sheet + header detection** (header row may not be row 1; merged cells; blank spacer rows; per-customer subtotal rows recognised).
3. **Column mapping:** rule-based synonyms first (e.g. `SUB HEAD`→loan number, `DIFF`→LTV, `INT/EMI`), AI suggestion for the rest from headers + masked samples; a person confirms every mapping. Mapping templates saved for re-runs.
4. **Rule checks on every row** (all local): missing CID, duplicate loan number, bad/future date, Aadhaar length, phone format, amount not parseable, negative amount, unknown loan type, unknown staff name (alias suggestions), customer subtotal mismatch (to the paisa), conflicting customer details across rows.
5. **AI explanations** (when on): a plain-English summary of each issue group with a suggested fix; suggestions are never applied without a person choosing them.
6. **Report:** counts (customers, loans, totals by type), every issue with sheet/row/column, severity (BLOCKER / WARNING / INFO), download as Excel. Missing data is always announced, never guessed.
7. **Commit:** only when there are no unresolved BLOCKERs and an MD accepts; one DB transaction; creates customers, phones, loans, opening-balance events, staff alias links, `customer_events` IMPORTED, an `import.committed` audit row with batch totals. Post-commit check recomputes per-customer totals from the DB and compares with the sheet.
8. A committed batch cannot be committed twice (idempotent by file hash); re-run supported on a fresh DB.

### 2.7 Loans (minimal, for import + 360)
- `loans`: id, customer, concern, type (GOLD/UNSECURED/BIKE/CAR), sub-head number (unique per concern), status (OPEN/REVIEW/CLOSED), principal (paise), ROI (bps/month), loan date, bill date, vehicle no/name, follow-by and support staff, source (IMPORT / NATIVE), scheme version (nullable — imported loans keep "legacy terms" in a jsonb).
- `loan_events` **append-only** (DB trigger): Stage 2 writes only `OPENING_BALANCE` (pending principal, pending interest, months due, last paid date/amount, as-of date). Balances are derived from events (pure function in `packages/domain`).

### 2.8 Security carry-ins (must land before real data is imported)
- **D1 data scope:** `can(actor, perm, { branchId? })`; every read service takes `Actor`; customer reads filtered to the actor's branch unless the role is all-branch (MD, OH, Compliance, Accounts, IT Admin).
- **D2 redaction:** server logs carry only error name/code + correlation id; `toAuditJson` denylist (`pin*`, `totp*`, `token*`, `secret*`, `aadhaar*`, `pan*`, `account*`, `mobileHash`) masks values; the audit viewer shows masked values.
- **D3 idempotency:** every mutating server action carries an idempotency key (hidden field added by `useFormAction`); table `idempotency_keys` (key, staff, action, result hash, created) — repeats return the first result.
- **D9 guessing:** escalating lock (15 min → 1 h → 24 h), per-IP sign-in throttle, alert to IT/MD on repeated locks, throttle passkey start.
- **D10 hardening:** app connects as a non-owner DB role (guards can't be disabled); HSTS + CSP; `__Host-` session cookie; audit-chain verify as a nightly job (page shows last result); backup-failure alert in My actions for IT/MD; latest audit seq/hash anchored in the `system.backup` row; session token rotated after 2-step.
- Search moves to POST with hashed phone lookup (no personal data in URLs or access logs); lists page and sort server-side.

### 2.9 Permissions added
`customers.view`, `customers.create`, `customers.edit`, `kyc.reveal` (COMPLIANCE), `documents.upload`, `documents.verify` (COMPLIANCE), `documents.auditPack` (COMPLIANCE, MD), `complaints.manage`, `referrals.manage`, `import.run` (MD, IT_ADMIN), `import.commit` (MD), `loans.view`. Exact role matrix is set in the contracts task and reviewed.

## 3. Build tracks
- **T0 Contracts** (first, alone): schema + one migration for all Stage 2 tables and guards; permissions; `Actor`-scoped read pattern; crypto v2 + lookup HMAC; idempotency infra; log/audit redaction; AI provider interface (+ fake); per-namespace i18n files; module skeletons (`packages/modules/customers`, `packages/modules/kyc`, `packages/modules/imports`, `packages/modules/ai`) with exported types/signatures; nav entries.
- **Parallel after T0** (each in its own worktree, owns its files and its i18n namespace; no drizzle migrations — schema changes go back to the controller):
  - **T1 Aadhaar QR** — decoder, signature, mobile hash, photo conversion, camera scanner component, upload decode.
  - **T2 Customers & registration** — services, vault store/reveal, dedupe, CID counter, registration wizard, list (server paging), side panel shell, search.
  - **T3 Documents & checklist** — uploads/versions/verification/expiry/checklist/audit pack, AI document reader + confirm UI.
  - **T4 Customer 360 & relationships** — tabs, F3/F4, notes/mentions, timeline, nominee, referral partners, complaints.
  - **T5 Importer** — parsing, mapping (+AI), rules, report, commit, post-commit check, synthetic test sheets.
  - **T6 Hardening** — D9 + D10 items.
- **T7 Integration** — merge, E2E journeys (register via QR fixture, upload/verify doc, reveal as Compliance, import synthetic sheet end-to-end, 360 F3/F4), 6 viewports + axe light/dark, whole-stage review, fixes.

## 4. Gate
- typecheck + lint + all unit/DB tests + E2E (6 viewports, axe light/dark) green in CI; both Docker images build.
- Synthetic sheets (incl. messy headers, subtotal rows, bad rows) import with every issue reported and per-customer subtotals matching to the paisa. **Real-sheet gate** runs when MMGC's Excel files arrive.
- Aadhaar QR: signature verification proven with a test key pair and with the bundled UIDAI certificate format; a tampered QR is rejected.
- No PII in logs, URLs or audit values (test asserts).
