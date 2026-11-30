// Docker smoke (Stage 3a integration): the same specs against an already-running container (docker compose), with no
// local Next server. Usage: E2E_PORT=<the container's host port> E2E_DB=<its database> DATABASE_ADMIN_URL=<its admin
// URL> pnpm exec tsx e2e/reset-db.ts && pnpm exec playwright test -c playwright.container.config.ts e2e/stage3a-journey.spec.ts
// The container must use the E2E keys and app-user password (see e2e/env.ts) so seeded secrets and sign-ins match.
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({ ...base, webServer: undefined, projects: base.projects?.filter((p) => p.name === 'functional') });
