# Items deferred from Stage 1 (must be picked up by later stages)

Source: Stage 1 final whole-branch review (Nov 2026). Each item names the stage that must handle it.

## Decided (product owner)
- **2-step for IT Admin and HR Admin: required.** Both now sign in with an authenticator code or passkey, like MD/OH/Accounts/Compliance (`MFA_REQUIRED_ROLES`). `PRIVILEGED_ROLES` follows, so HR Admin is now MD-only to grant or reset (closes "HR can create HR admins"). Revisit when Stage 3 gives custody/approval powers to Appraiser/Locker/Banker/Investment roles. **Appraiser: done (28 Nov 2026, product decision)** — Stage 3a gives the Appraiser the chain's check step, so APPRAISER is in `MFA_REQUIRED_ROLES` and therefore MD-only to grant. Locker/Banker/Investment: revisit in Stages 4/7.

## Stage 2 (customers, KYC, import) — first tasks
- **D1 Data scope:** read services take no `Actor`; branch scope (`Actor.branchId`) is unused; `can()` is global. Decide `can(actor, perm, { branchId })` and pass `Actor` to every read service before customers exist. Audit every Aadhaar reveal.
- **D2 Redaction:** web action logging prints raw errors (Drizzle error messages contain query params) — log only name/code/correlation id. Add a key denylist in `toAuditJson` (`pin*`, `totp*`, `token`, `aadhaar*`); the audit viewer shows `after` raw.
- **D3 Idempotency keys** on every mutating request (spec 7.2) — design in Stage 2, mandatory before Stage 3 money flows.
- Search uses GET query strings — phone/CID searches will put personal data in URLs/logs; switch to POST or hashed lookups.
- `DataTable` sorts in memory — customer lists need server-side paging/sorting.
- GCM secrets: introduce a `v2` format with associated data (bind ciphertext to the row) for the KYC vault.
- Test hygiene: clone-retry backoff in the test-DB harness, `pgCode` cause depth limit, `expires_at` indexes, order-independent audit tests, E2E coupling via the "Ordinary" purity label, `$onUpdate` for `updated_at` on new tables.
- UX carry-overs: drawer focus after navigation, `next` preserved through 2-step, ConfirmButton focus after submit, `selectorRef` write during render, `parseSort` ids with dots, sort control on phones.
- `changePin` session check should reuse `getSessionContext` idle logic; audit a failed session mark in `verifySessionMfa`.

## Before importing MMGC's real data
- **D9 Online guessing:** escalating lock durations, per-IP throttling, alert on repeated locks (also throttle `startPasskeyLogin`).
- **D10 Hardening:** separate non-owner DB role for the app (so append-only guards can't be disabled), HSTS + CSP, `__Host-` session cookie, backup-failure alerting, move audit-chain verification to a nightly job and anchor the latest audit seq/hash in the `system.backup` audit row, token rotation after 2-step.

## Stage 3 (lending core)
- **D6** Limit settings (approval, cash) must fail closed when a stored value is invalid (today they fall back to defaults).
- **D7** Versioned parse-on-read for scheme configs (configs carry no schema version; loans pin old versions).
- **D8** Loan numbers need a dedicated counter table (never `updateSetting` on `loan.series`); loans pin the gold-rate id they used and refuse a stale rate (no max age today).
- Parsing: `parseGrams`/`parsePercentToBps` strip commas/spaces leniently ("12,345" can mean 12 kg) — make strict before appraisal; safe-integer guard on percent; negative `formatINR(…,'never')` → "-₹0".
- Gold rates: approver note stored only in audit reason; no withdraw path for own proposal; duplicate pending proposals; `setSchemeActive` audit without before/after; no no-op detection on settings saves.
- Table-driven permission-matrix tests; ROLES count test.

## Before go-live
- **D11** Break-glass CLI to recover when the only MD loses their phone (audited).
- **D12** Require PIN re-entry to add a passkey; remove passkeys on PIN change.
- Passkey login vs concurrent admin reset race (guarded counter update + active re-check); `userHandle` cross-check.

## Later (ops / audit pack)
- Backup: a failed success-audit write triggers a duplicate dump on retry; `pruned` under-reports on partial batch failure; tiny orphan window on timeout during multipart completion.
- Audit digest: jsonb `null` vs SQL NULL in before/after (Stage 8 audit pack).
- GSTIN format validation (Stage 8). `formatINRShort` boundary rounding (dashboard stages).
- Error screen imports all of `en.json`; `int()`/`json()` action messages not i18n — fix when Tamil is added.
