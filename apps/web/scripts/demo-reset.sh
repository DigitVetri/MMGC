#!/usr/bin/env bash
# Fresh presentation data: drops and recreates the mmgc_demo database (never the development
# database mmgc), migrates it, creates the app's database user and runs the demo seed (DEMO.md steps 2–3).
# The 2-step secrets in presenter-login.md are kept, so the authenticator app keeps working.
set -euo pipefail
cd "$(dirname "$0")/../../.."
set -a; . ./.env; set +a
export DEMO_OWNER_URL=postgres://mmgc:mmgc@localhost:55432/mmgc_demo
docker exec mmgc360-postgres-1 psql -q -U mmgc -d postgres -c "DROP DATABASE IF EXISTS mmgc_demo WITH (FORCE)" -c "CREATE DATABASE mmgc_demo"
DATABASE_URL=$DEMO_OWNER_URL pnpm -s db:migrate
DATABASE_OWNER_URL=$DEMO_OWNER_URL APP_DB_USER=mmgc_demo_web APP_DB_PASSWORD=mmgc-demo-local-only-pw pnpm -s db:app-user
cd apps/web && DATABASE_URL=$DEMO_OWNER_URL pnpm exec tsx scripts/demo-seed.ts | grep -E '^•|written'
echo "Fresh demo data is ready."
