# MMGC-360 — Gold Finance ERP

Built by DigitalVetri for Max O Max Gold Consulting (MMGC).

- **Design spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md`
- **Plans:** `docs/superpowers/plans/`
- **References:** `docs/reference/`

## Run it locally

```bash
corepack enable
pnpm install
cp .env.example .env    # set APP_ENCRYPTION_KEY, APP_LOOKUP_KEY and APP_DB_PASSWORD (+ the same password in DATABASE_URL)
ln -s ../../.env apps/web/.env
pnpm services:up        # Postgres (:55432) + SeaweedFS S3 (:58333) in Docker
set -a; . ./.env; set +a
pnpm db:migrate         # as the owner (DATABASE_OWNER_URL)
pnpm db:app-user        # creates the app's DB user mmgc_web (see "Database roles")
SEED_MD_MOBILE=98xxxxxxxx SEED_MD_NAME="Your Name" pnpm db:seed   # prints the first MD's starter PIN
pnpm dev                # http://localhost:3200
```

Object storage is SeaweedFS locally (its S3 identity in `docker/seaweedfs/s3.json` is dev-only). The app creates its own buckets on first use, so there is no bucket-setup step. Production uses AWS S3.

## Quality gate

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e
```

- **Unit and integration tests:** they run against a real Postgres. Each test file gets its own database. The backup test needs `pg_dump` 17 on the PATH (or `PG_DUMP_BIN`); the storage test skips itself unless `S3_ENDPOINT` is set.
- **E2E:** runs the production build on port 3210 against a throwaway `mmgc_e2e` database. A `setup` project signs in once, the `functional` project runs the user journeys on a laptop, then layout and axe accessibility specs run at 6 screen sizes (360, 390, 768, 1024, 1440, 1920 px). The gate allows zero serious or critical axe violations.

## Full stack in Docker

```bash
docker compose --profile app up -d --build   # web on :3200, worker, migrations, Postgres, SeaweedFS
curl -s localhost:3200/api/health
```

This compose file is for local / VPS-dev use. It binds web to `127.0.0.1:3200` and its defaults are dev-only values. **Production must set these in `.env`** (compose reads `.env` for interpolation, so values there win over the defaults): `APP_ORIGIN` (default `http://localhost:3200`), `WEBAUTHN_RP_ID` (`localhost`), `SESSION_COOKIE_SECURE` (`false`; use `true` on https), `TRUSTED_PROXY_HOPS` (`0` when browsers reach the container directly, `1` behind one reverse proxy), `APP_DB_PASSWORD` (web and worker connect as `APP_DB_USER`, default `mmgc_web`, with this password; the `app-db-user` service creates the user after migrations), and `DATABASE_OWNER_URL_DOCKER` (the owner, used only by `migrate` and `app-db-user`). Leave `DATABASE_URL_DOCKER` unset unless the app user lives elsewhere; if you set it, it must be the **app user**, never the owner — web and worker refuse to start in production as a superuser or table owner. `DATABASE_URL` in `.env` points at `localhost` for host-side tooling, so compose uses its own variables. web and worker get no owner or admin URL (compose blanks them). Use a strong owner password in production, never the `mmgc:mmgc` default.

- Compose points `S3_ENDPOINT` at the `seaweedfs` container; other values come from `.env`.
- web and worker use `restart: unless-stopped`. The worker has a healthcheck that passes while its heartbeat row is under 150 s old.
- The worker and migrate containers run `tsx` directly; pnpm is not used (and nothing is downloaded) at container start.

## Database roles (D10)

- **Owner** (`DATABASE_OWNER_URL`, `mmgc` locally): owns every table. Used only by migrations and `pnpm db:app-user`.
- **`mmgc_app`** (created by the migrations): a NOLOGIN role with read/write on all tables, sequences and functions, but not owner. A member cannot `ALTER`/`DROP`/`TRUNCATE` tables, `DISABLE TRIGGER`, or set `session_replication_role`, so the append-only guards (audit log, settings, scheme versions, customer and loan events, AI calls) hold even if the app is compromised. Tested in `apps/worker/src/ops/app-db-user.test.ts`.
- **App user** (`APP_DB_USER`, default `mmgc_web`): the LOGIN user in `DATABASE_URL` for web and worker. `pnpm db:app-user` creates it (or rotates its password when re-run), grants it `mmgc_app` and `CONNECT`, revokes from it every privilege a `forbid_mutation()` trigger forbids — `UPDATE`/`DELETE`/`TRUNCATE` on the append-only tables, `TRUNCATE` on tables that must never be emptied — read from the database catalogue on each run, so a table a later migration makes append-only is covered without a code change (the triggers are then a second line, not the only one; re-run it after every migration — compose does), lets it read the migrations journal (for `pg_dump`), and installs / hands over the `pgboss` job-queue schema to it. It refuses a superuser or a table owner. Passwords are read from the environment, never the command line. Docker compose runs this step as the `app-db-user` service before web and worker start.
- After the migrations, check the role exists: `psql "$DATABASE_OWNER_URL" -c "SELECT rolname FROM pg_roles WHERE rolname = 'mmgc_app'"`. Migration 0013 skips creating it (with a NOTICE) when the migrating user lacks CREATEROLE; then create it once as a superuser by re-running that block of `packages/db/drizzle/0013_stage2_customers_kyc_import.sql`.

## Security headers and sign-in protection

- `src/proxy.ts` sends a per-request nonce CSP (`script-src 'nonce-…' 'strict-dynamic'`, no `unsafe-inline` for scripts) and, in https mode (`SESSION_COOKIE_SECURE=true` or production default), HSTS (2 years, sub-domains) and `upgrade-insecure-requests`. The session cookie is then named `__Host-mmgc_session`. CSP violations are posted to `/api/csp-report`, which logs a redacted summary (directive, blocked origin, page path), at most 10 a minute per client IP (IPv6 per /64; requests with no known IP share one bucket).
- **HSTS caveat:** `includeSubDomains` makes browsers refuse plain http on *every* sub-domain of the app's host for two years. Serve the app on a host whose sub-domains are all https (e.g. `erp.example.in`, not the bare company domain if other sub-domains still use http), or drop `includeSubDomains` in `security-headers.ts` before the first https launch — it cannot be taken back quickly once browsers have seen it.
- Sign-in guessing (D9): locks escalate 15 min → 1 h → 24 h; the second and later locks raise a My-actions item for IT Admin and MD. While locked the PIN is not checked at all, and every answer is the same "do not match" (no account or lock oracle); a valid fingerprint / Face ID sign-in still works. Per IP (IPv6 by /64), sign-in pauses for 15 minutes after failures against 10 different accounts or 50 failures; requests with no known IP share one bucket with higher limits, and IT Admin is alerted when it trips. With an https `APP_ORIGIN` a production server **refuses to start** when `TRUSTED_PROXY_HOPS` is 0, because then no client IP is known and the whole company would share one bucket (a few dozen bad sign-ins would pause everyone). Set `TRUSTED_PROXY_HOPS=1` behind one reverse proxy; only if browsers really reach the app directly, set `ALLOW_UNKNOWN_CLIENT_IP=true` (it then starts with a warning). Even in that shared bucket a verified fingerprint / Face ID sign-in still works.
- Startup (production): web and worker refuse to start if `DATABASE_URL` is a superuser or (a member of) the table owner; the web server also refuses if the database cannot be reached to check that.
- Error logs (D2): in production, error objects printed by Next, `onRequestError` and unhandled rejections are reduced to name, code, digest and stack frames (no message; our own plain-English DomainError messages are kept). Coverage is partial: a library that formats an error into a string itself is not caught.
- Nightly at 03:30 IST the worker verifies the audit chain (`audit.verify`, stored in `system_job_runs`); the audit page shows that result. A broken chain or a failed backup raises a My-actions item for IT Admin and MD. Each `system.backup` audit row carries the latest audit seq/hash (`auditAnchor`).

## Backups

- **Schedule:** the worker takes a `pg_dump` every night at 01:00 IST and keeps 30 days in the `mmgc-backups` bucket.
- **Import row copies:** at 03:45 IST the worker empties the per-row copies (names, phones, addresses, dates of birth) of imports committed longer ago than the MD setting *Imported sheet details* (90 days by default); the issues, decisions and totals stay.
- **Manual commands:**
  - `pnpm --filter @mmgc/worker backup:now`: take a backup now.
  - `pnpm --filter @mmgc/worker restore-drill`: restore the newest backup into a scratch database, check it, then drop it. Run this monthly.
  - In Docker the worker holds no admin URL; pass it for the drill only: `docker compose run --rm -e DATABASE_ADMIN_URL=postgres://<admin>@postgres:5432/postgres worker node_modules/.bin/tsx src/restore-drill.ts`.

## Aadhaar Secure QR, uploads and the reverse proxy

- **UIDAI certificate:** ops installs UIDAI's published Secure QR certificate on the server (never in git or an image) and points `AADHAAR_QR_CERT_PEM_PATH` at it (host runs) or `AADHAAR_QR_CERT_PEM_PATH_DOCKER` (compose mounts `docker/uidai/` read-only at `/etc/mmgc/uidai`; see `docker/uidai/README.md`). Comma-separate several files during a rotation; a replaced file is picked up without a restart. The committed E2E test signer is refused in production.
- **No certificate = no start:** without a readable certificate every scanned QR would be saved as "not verified" and every new customer flagged, so a production server **refuses to start**. Only to run without QR verification for a while, set `ALLOW_NO_AADHAAR_CERT=true`: the server then starts with a SECURITY WARNING on every start and the MDs get a My-actions item, which closes by itself once a certificate is installed.
- **Customers flagged before a certificate was installed** (and imported customers) can be verified later: Customer 360 → Identity checks → *Verify with Aadhaar QR* (front desk or Compliance). The QR's name, date of birth and last 4 digits must match the record; the photo from a verified QR becomes the customer's photo. Compliance clears *Imported, not checked* there after review.
- **Upload sizes:** documents up to 10 MB, Aadhaar QR images/PDFs up to 9.5 MB, Excel imports up to 20 MB, and (Stage 3a) a payout's bank / UPI payment proof and the lot photos taken at the payout check up to 10 MB each (about 10.3 MB with the form). These route handlers (`/api/documents/upload`, `/api/aadhaar/decode`, `/admin/import/upload`, `/accounts/payouts/proof` and `/accounts/payouts/proof/lot`) are left out of the Next proxy (its 10 MB body buffer would cut them short) and count bytes themselves while reading. The proof view under the same path sends its own sandboxing CSP.
- **Reverse proxy (nginx example):** allow the largest body and the long import steps:

  ```nginx
  client_max_body_size 21m;          # 20 MB import + multipart overhead
  proxy_read_timeout 300s;           # import check / commit of a large sheet can take minutes
  proxy_send_timeout 300s;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;   # with TRUSTED_PROXY_HOPS=1
  ```

  Import checks, dry runs and commits run in worker threads inside the web process (`IMPORT_MAX_WORKERS`, default 2; `IMPORT_JOB_TIMEOUT_MINUTES`, default 15); the page polls for the result, so a single request does not stay open for the whole step, but the upload itself must get through.

## Stage 3a: lending core

- **Worker jobs** (`apps/worker`): besides the Stage 1–2 jobs, `workflow.escalate` (every minute: reminders and escalations of overdue approval steps) and `loan.documents` (every minute: generates the agreement, appraisal slip and receipt of booked loans from their outbox rows; retries with backoff and tells Accounts in My actions after 3 failed attempts). The web also generates them right after the payout check; the job only catches up.
- **Settings an MD must choose before lending starts** (no defaults; until set, the feature waits):
  - **Booking is refused** until set: the oldest gold rate a loan may use (`appraisal.maxRateAgeDays`, Appraisals → Settings), a loan number series for each concern (Settings), and a FINAL loan agreement (Document templates; decision Q4). Loans to flagged customers are refused until the MD chooses Block or Warn (`customers.flaggedLoanPolicy`, Settings).
  - **A gold-loan request cannot be routed to its approval step** (submit is refused) until the OH approval limit is set (`approval.limits`, Settings).
  - **Does not block:** without the best-fit rule (`appraisal.bestFitRule`) the appraisal simply recommends no scheme; without each role's department (`org.roleDepartments`) escalation skips the department head; without a GOLD_LOAN document checklist (Settings → Document checklists) a request is submitted with no required documents (an open question for MMGC).
  - Schemes are saved with every interest rule chosen (scheme settings v2).
- **PDFs** are rendered in-process (pdfkit with the embedded Noto Sans Tamil font and logo; sharp for jewel thumbnails) — nothing to install in the images.
- **Database:** migrations 0015–0019. 0018 adds the opening anchor of imported loans, the loan-documents outbox (`loan_document_jobs`) and unique business references on payouts (`request_round`), booked loans (one per appraisal) and disbursal postings. 0019 (final review) adds the customer's saved UPI ids (KYC vault), the payment proof rule (uploaded by the preparer, never the checker), one live payout per UTR, one opening-balance posting per loan event, one generated document per loan and kind, and freezes a booked loan's terms. **0019 has no backfill:** it needs a database with no Stage 3a payouts, opening-balance postings or test loans — reset dev / staging / E2E databases before migrating (production holds no Stage 3a rows yet).
- **Worker job** `ledger.opening-balances`: "Post opening balances" on the Ledger page queues a run; the worker posts each imported loan in its own short transaction and the page shows the progress.

## Stage 4: gold custody

- **Settings an MD must choose before custody alerts and audits run** (no defaults; each unset one is an MD item in My actions, closed once saved; Settings → Custody):
  - `custody.weightToleranceMg` — the weight tolerance in mg. **Unset reads 0 mg**: hand-overs keep working and any difference freezes the lot (decision 28 Nov); the screens say so.
  - `custody.handoverAlert` (reminders and the OH alert for unreceived hand-overs) and `custody.counterToLocker` (gold left at the counter) — until set, no escalation.
  - `custody.unfreeze` — **unfreezing is refused** until set.
  - `custody.audit` — **no surprise audits are created** until set; `custody.openingLots` — opening lots of imported gold loans are refused until set (asked for once such a loan waits).
  - `custody.transitAlert` — gold in transit is listed on the board but raises no alert until set (`sla.hours.goldInTransit` is no longer read); `custody.runnerLocation` — **runner legs are refused** (and offline steps wait on the phone) until set; `custody.syncConflict` — unset freezes the lot on an offline conflict (fail closed).
  - `insurance.check` — the daily check records "setting not set" until set.
  The open questions behind each are in `docs/decisions-2026-11-28-later-stages.md` → "Open questions for MMGC (Stage 4)".
- **Uploads and the reverse proxy:** `/custody/photos` (hand-over, audit, verification and flag photos) and `/custody/insurance/upload` (policy documents) take up to 10 MB each (about 10.3 MB with the form). Both are left out of the Next proxy (path boundary) and count bytes themselves; the nginx `client_max_body_size 21m` above covers them. `/custody/sync` (the runner's queued steps, JSON, at most 50 a call) stays inside the proxy.
- **Service worker (runner phones):** `/sw.js` is registered from `/field` with scope `/`, but caches only the `/field` page and `/_next/static` build files — never an API, route handler, redirect, error or other-origin response, and nothing with customer data. Serve `/sw.js` from the app origin (no CDN rewrite) so the scope stays valid; a new deploy takes over on the next reload. Sign-out sends any queued runner steps first, removes the phone's field data, and tells the worker to forget `/field`; unsent steps stay on the phone for their owner (another person cannot use the field app there until they are sent).
- **"Another phone" means another browser sign-in, not another handset.** The two-people / two-phones rule compares a device id the server sets in an httpOnly cookie. A private window or cleared cookies give the same phone a new id, so the rule proves two people on two sign-ins; it is not a hardware guarantee (there is no device attestation). Staff training should say so.
- **Worker jobs (Stage 4):** `custody-handover-watch` and `custody-transit-watch` (every 5 minutes), `custody-audit-watch` (hourly at :20) and `insurance-check` (06:00 IST).
- **Database:** migrations 0020–0023 (0023: a weighed surprise-audit result must be at the audit's branch, and an out-of-tolerance or photo-flagged weighing leaves its lot frozen). The custody record is append-only and guarded in the database; `custodyConsistencyViolations` (in `@mmgc/custody/kernel`) is checked after every E2E run.

## Stage 3b: servicing, purchase, EMI loans, policies

- **Worker jobs** (`apps/worker`, IST): `documents-generate` (every minute: receipts, closure / part-release slips, top-up addendum, a renewed loan's agreement, purchase consent form and slip, EMI foreclosure quote — from `document_jobs`; backoff, Accounts told after 3 failures), `policies-daily-report` (every 15 minutes, sends once a day after `policies.dailyReportTime`), `emi-overdue` (06:30), `renewals-due` (06:45; also raises top-up offers for customers who opted in), `interest-month-end` (23:30 on the last day; does nothing unless `ledger.interestRecognition` says so).
- **Settings an MD must set before each feature works** (no defaults; until set the action is refused with a plain message naming the setting): payments — `payments.backdate`, `payments.upiVpa` (receipts print without the QR until set), `ledger.interestRecognition`; top-up / renewal — `servicing.topUp`, `servicing.renewal.scheme`, `servicing.renewal.oldLoanClosingRules`, `servicing.renewal.renewalDayInterest`; closing — `closing.roundingTolerancePaise`; imported loans — `servicing.openingCorrection`; purchase — `purchase.deductions`, `purchase.shortfall`, `purchase.deductionAccounting`, `purchase.rateBasis`. FINAL document templates are needed for the top-up addendum, the purchase consent form and slip (decision Q4); receipts and slips print "DRAFT wording" until an MD publishes a FINAL one. EMI schemes refuse a percentage late charge and part-month foreclosure interest until MMGC gives the rule. Placeholders (operational, change any time): `servicing.renewalOfferDaysBeforeMaturity` (7), `servicing.topUpListMinPaise` (₹1,000), `vehicles.insuranceReminderDays` (30), `policies.dailyReportTime` (08:00).
- **One MD alone** (product owner, 3 Dec): an MD's gold rate and an MD's imported-loan scheme apply at once; every MD sees a note in My actions.
- **Uploads:** payment proofs, part-release photos, hand-back photos and purchase consent photos are at most 10 MB each — keep the reverse proxy's body limit at least that (see "Aadhaar Secure QR, uploads and the reverse proxy").
- **Database:** migrations 0024–0029 (after Stage 4's 0020–0023). 0029 (integration) lets an MD set a gold rate and assign an imported loan's scheme alone, lets a DRAFT purchase be cancelled, and adds the AI purpose SCHEME_SUGGEST. Drop and re-migrate any dev database that ran the pre-2-Dec 3b migrations.

## Stage 7: funding, investors, treasury, profit

Before pledging, investments, the funding check and profit run, an MD sets these in Settings (with the advisor / CA). None has a default. The full list, one line each, is in `docs/decisions-2026-11-28-later-stages.md` under "Open questions for MMGC (Stage 7)".

- Pledging: `pledging.*`, `ipm.approvals`.
- Investors: `investors.eligibility`, `investments.*`, `funding.cashAllowed`, `tds.investor`.
- Treasury: `funding.reserves` (the funding check starts when this is set), `funding.checkScope`, `funding.ownCapital`.
- Profit: `profit.staffCost`, `profit.expectedLossTable`.

The funding check runs inside every approval that moves money for takeovers, and for the other types in `funding.checkScope`. It runs again when the payout is prepared. An approval that passes sets its money aside for 24 hours (`funding_earmarks`). One that does not is refused, and the Banker gets a "raise it" item.

## Production notes

- **Storage:** use AWS S3 with the buckets (`S3_BUCKET_FILES`, `S3_BUCKET_BACKUPS`) pre-provisioned and **versioning enabled**. Leave `S3_ENDPOINT` unset and give the app an IAM identity limited to those buckets.
- **HTTPS and cookies:** serve over HTTPS and keep `SESSION_COOKIE_SECURE=true` (`false` is only for local http development). Set `APP_ORIGIN` and `WEBAUTHN_RP_ID` to the real host name.
- **Proxy:** set `TRUSTED_PROXY_HOPS=1` behind one reverse proxy so rate limits and the audit log see the real client IP. Leave it `0` otherwise, or clients could spoof their address.
- **Secrets:** generate a fresh `APP_ENCRYPTION_KEY` and a different `APP_LOOKUP_KEY`, change the database password, and never reuse the dev S3 identity.

## Layout

| Path | What it holds |
|---|---|
| `apps/web` | Next.js app: screens and server actions |
| `apps/worker` | Background jobs |
| `packages/domain` | Pure business maths (money in paise, gold in mg) |
| `packages/db` | Schema, migrations, test-database harness |
| `packages/modules/*` | Business modules (`platform`, `lending`, …) |
| `packages/ui` | Design-system components |
