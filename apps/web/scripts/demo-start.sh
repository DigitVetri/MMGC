#!/usr/bin/env bash
# Starts the app on http://localhost:3300 against the mmgc_demo database (sample data from demo-reset.sh).
# Default: dev mode (no build, quick to start). DEMO_BUILD=1 builds and runs the production server instead.
# Leave the terminal open; Ctrl+C stops the server.
set -euo pipefail
cd "$(dirname "$0")/../../.."
set -a; . ./.env; set +a
mkdir -p ~/.mmgc-demo
[ -f ~/.mmgc-demo/qr-placeholder.pem ] || openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null \
  | openssl pkey -pubout -out ~/.mmgc-demo/qr-placeholder.pem
export DATABASE_URL=postgres://mmgc_demo_web:mmgc-demo-local-only-pw@localhost:55432/mmgc_demo \
  APP_ORIGIN=http://localhost:3300 WEBAUTHN_RP_ID=localhost SESSION_COOKIE_SECURE=false \
  AADHAAR_QR_CERT_PEM_PATH="$HOME/.mmgc-demo/qr-placeholder.pem" ANTHROPIC_API_KEY=
if [ "${DEMO_BUILD:-0}" = 1 ]; then
  pnpm build
  cd apps/web && echo "Starting on http://localhost:3300 …" && exec pnpm exec next start --port 3300
fi
cd apps/web && echo "Starting on http://localhost:3300 (dev mode) …" && exec pnpm exec next dev --port 3300
