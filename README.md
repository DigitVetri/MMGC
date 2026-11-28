# MMGC-360 — Gold Finance ERP

Built by DigitalVetri for Max O Max Gold Consulting (MMGC).

- **Design spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md`
- **Plans:** `docs/superpowers/plans/`
- **References:** `docs/reference/`

## Run it locally

```bash
corepack enable
pnpm install
cp .env.example .env    # set APP_ENCRYPTION_KEY and APP_LOOKUP_KEY (command inside the file)
ln -s ../../.env apps/web/.env
pnpm services:up        # Postgres (:55432) + SeaweedFS S3 (:58333) in Docker
pnpm db:migrate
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

This compose file is for local / VPS-dev use. It binds web to `127.0.0.1:3200` and its defaults are dev-only values. **Production must set these in `.env`** (compose reads `.env` for interpolation, so values there win over the defaults): `APP_ORIGIN` (default `http://localhost:3200`), `WEBAUTHN_RP_ID` (`localhost`), `SESSION_COOKIE_SECURE` (`false`; use `true` on https), `TRUSTED_PROXY_HOPS` (`0` when browsers reach the container directly, `1` behind one reverse proxy), and `DATABASE_URL_DOCKER` / `DATABASE_ADMIN_URL_DOCKER` (the in-network DB URLs; `DATABASE_URL` in `.env` points at `localhost` for host-side tooling, so compose uses its own variable). Use a non-superuser DB role and a strong password in production, never the `mmgc:mmgc` default.

- Compose points `S3_ENDPOINT` at the `seaweedfs` container; other values come from `.env`.
- web and worker use `restart: unless-stopped`. The worker has a healthcheck that passes while its heartbeat row is under 150 s old.
- The worker and migrate containers run `tsx` directly; pnpm is not used (and nothing is downloaded) at container start.

## Backups

- **Schedule:** the worker takes a `pg_dump` every night at 01:00 IST and keeps 30 days in the `mmgc-backups` bucket.
- **Manual commands:**
  - `pnpm --filter @mmgc/worker backup:now`: take a backup now.
  - `pnpm --filter @mmgc/worker restore-drill`: restore the newest backup into a scratch database, check it, then drop it. Run this monthly.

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
