# Stage 1D — Passkeys, Background Worker & Backups, Docker, CI, Responsive & Accessibility Gate — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish Stage 1. This part adds:
- fingerprint / Face ID sign-in (WebAuthn passkeys)
- the background worker (pg-boss) with heartbeat, session clean-up and nightly `pg_dump` backups to S3/MinIO with 30-day retention, plus a restore drill
- Docker images and a full-stack compose
- GitHub Actions CI
- the Stage 1 quality gate: end-to-end tests at 6 screen sizes plus automated accessibility checks

**Architecture:**
- **Passkeys:** they live in `@mmgc/platform`, use `@simplewebauthn/server@13`, and store single-use challenges in `auth_challenges`. A passkey sign-in requires user verification (biometric), so the session counts as 2-step verified.
- **Worker:** `apps/worker` is a separate Node process that shares `@mmgc/db`/`@mmgc/platform` and uses pg-boss inside the same Postgres.
- **Backups:** a backup streams `pg_dump --format=custom` straight to object storage.
- **Delivery:** Docker images are built from the monorepo; the web image uses Next.js standalone output.

**Tech Stack:** `@simplewebauthn/server@13`, `@simplewebauthn/browser@13`, `pg-boss@10`, `@aws-sdk/client-s3` + `@aws-sdk/lib-storage`, Docker, GitHub Actions, Playwright + `@axe-core/playwright`.

**Prerequisite:** Stages 1A–1C are complete and green.

## Global Constraints

Same as 1A–1C. In addition:

**Secrets**
- Never pass the database password on a command line. Use `PGPASSWORD` in the child's environment.

**Worker behaviour**
- Worker schedules use the `Asia/Kolkata` time zone.
- The web health check must not fail just because the worker is down. It reports the worker's state separately.

**Stage 1 gate**
- The gate is: typecheck + lint + all unit/integration tests + all E2E at 6 viewports + zero serious/critical axe violations.

---

## File map (this part)

```
packages/db/src/schema/system.ts                 worker_heartbeats (+ migration 0008)
packages/modules/platform/src/auth/passkeys.ts   WebAuthn registration/login
packages/modules/platform/src/auth/passkeys.test.ts
packages/modules/platform/src/storage.ts         S3/MinIO helpers
apps/web/src/server/webauthn.ts                  RP config from env
apps/web/src/app/(auth)/login/passkey-button.tsx + passkey actions in login/actions.ts
apps/web/src/app/(app)/account/{page.tsx,passkeys.tsx,actions.ts}
apps/web/src/app/api/health/route.ts             (+ worker status)
apps/web/e2e/passkey.spec.ts auth.setup.ts responsive.spec.ts a11y.spec.ts
apps/worker/  package.json tsconfig.json vitest.config.ts
  src/index.ts  src/jobs/{heartbeat,cleanup,backup}.ts  src/jobs/*.test.ts  src/restore-drill.ts  src/backup-now.ts
docker/web.Dockerfile docker/worker.Dockerfile .dockerignore docker-compose.yml (app profile)
.github/workflows/ci.yml   README.md
```

---

### Task 17: Fingerprint / Face ID sign-in (passkeys)

**Files:**
- Create:
  - `packages/modules/platform/src/auth/passkeys.ts`
  - `apps/web/src/server/webauthn.ts`
  - `apps/web/src/app/(auth)/login/passkey-button.tsx`
  - `apps/web/src/app/(app)/account/{page.tsx,passkeys.tsx,actions.ts}`
- Modify:
  - `packages/modules/platform/src/auth/index.ts`
  - `apps/web/src/app/(auth)/login/actions.ts`
  - `apps/web/src/app/(auth)/login/page.tsx`
- Test:
  - `packages/modules/platform/src/auth/passkeys.test.ts`
  - `apps/web/e2e/passkey.spec.ts`

**Interfaces:**
- Consumes: `passkeys`, `authChallenges`, `staff` (db); `createSession`, `requiresMfa`, `rolesOf`, `recordAudit`, `ValidationError`, `NotFoundError` (platform).
- Produces (`@mmgc/platform`):
  - **Config:** `interface WebAuthnConfig { rpId: string; rpName: string; origin: string }`
  - **Listing and removal:**
    - `listPasskeys(db, staffId): Promise<{ id; deviceName; createdAt; lastUsedAt }[]>`
    - `removePasskey(db, staffId, passkeyId): Promise<void>`
  - **Registration:**
    - `startPasskeyRegistration(db, cfg, staffId): Promise<PublicKeyCredentialCreationOptionsJSON>`
    - `finishPasskeyRegistration(db, cfg, { staffId, response: RegistrationResponseJSON, deviceName }): Promise<void>`
  - **Login:**
    - `startPasskeyLogin(db, cfg): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }>`
    - `finishPasskeyLogin(db, cfg, { challengeId, response: AuthenticationResponseJSON, ip?, userAgent? }, now?): Promise<LoginResult>`. The session is created with `mfaVerified: true`.

- [ ] **Step 1: Install**

Run:
```bash
pnpm --filter @mmgc/platform add @simplewebauthn/server@^13
pnpm --filter @mmgc/web add @simplewebauthn/browser@^13
```

- [ ] **Step 2: Write the failing service tests** (WebAuthn crypto is mocked here; the E2E test in Step 6 exercises it for real)

`packages/modules/platform/src/auth/passkeys.test.ts`:
```ts
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { authChallenges, eq, passkeys, staff } from '@mmgc/db';

vi.mock('@simplewebauthn/server', async (orig) => ({
  ...(await orig<typeof import('@simplewebauthn/server')>()),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));
import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';

import { makeStaff } from '../testing/fixtures';
import {
  ValidationError, finishPasskeyLogin, finishPasskeyRegistration, getSessionContext, listPasskeys, removePasskey,
  startPasskeyLogin, startPasskeyRegistration,
} from '../index';

const cfg = { rpId: 'localhost', rpName: 'MMGC-360', origin: 'http://localhost:3000' };
let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });
beforeEach(() => {
  vi.mocked(verifyRegistrationResponse).mockReset();
  vi.mocked(verifyAuthenticationResponse).mockReset();
});

const fakeRegistration = (id: string) =>
  ({ verified: true, registrationInfo: { credential: { id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] } } }) as never;

async function register(staffId: string, credId: string) {
  await startPasskeyRegistration(t.db, cfg, staffId);
  vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(fakeRegistration(credId));
  await finishPasskeyRegistration(t.db, cfg, { staffId, response: { id: credId } as never, deviceName: 'Test phone' });
}

describe('passkey registration', () => {
  it('stores a verified credential and consumes the challenge', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const options = await startPasskeyRegistration(t.db, cfg, s.id);
    expect(options.rp.id).toBe('localhost');
    expect(options.authenticatorSelection?.userVerification).toBe('required');
    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce(fakeRegistration('cred-1'));
    await finishPasskeyRegistration(t.db, cfg, { staffId: s.id, response: { id: 'cred-1' } as never, deviceName: "Dheepak's phone" });
    expect((await listPasskeys(t.db, s.id)).map((p) => p.deviceName)).toEqual(["Dheepak's phone"]);
    expect(await t.db.select().from(authChallenges).where(eq(authChallenges.staffId, s.id))).toHaveLength(0);
  });

  it('rejects when there is no live challenge or verification fails', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(finishPasskeyRegistration(t.db, cfg, { staffId: s.id, response: {} as never, deviceName: 'x' })).rejects.toThrow(ValidationError);
    await startPasskeyRegistration(t.db, cfg, s.id);
    vi.mocked(verifyRegistrationResponse).mockResolvedValueOnce({ verified: false } as never);
    await expect(finishPasskeyRegistration(t.db, cfg, { staffId: s.id, response: {} as never, deviceName: 'x' })).rejects.toThrow(ValidationError);
  });

  it('removes only your own passkey', async () => {
    const a = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const b = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(a.id, 'cred-a');
    await removePasskey(t.db, b.id, 'cred-a');
    expect(await listPasskeys(t.db, a.id)).toHaveLength(1);
    await removePasskey(t.db, a.id, 'cred-a');
    expect(await listPasskeys(t.db, a.id)).toHaveLength(0);
  });
});

describe('passkey login', () => {
  it('signs in, marks the session 2-step verified, updates the counter, single-use challenge', async () => {
    const s = await makeStaff(t.db, { roles: ['MD'], totpSecret: 'JBSWY3DPEHPK3PXP' });
    await register(s.id, 'cred-md');
    const { challengeId } = await startPasskeyLogin(t.db, cfg);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({ verified: true, authenticationInfo: { newCounter: 7 } } as never);
    const r = await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-md' } as never });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ctx = await getSessionContext(t.db, r.token);
    expect(ctx?.mfaVerified).toBe(true);
    const [pk] = await t.db.select().from(passkeys).where(eq(passkeys.id, 'cred-md'));
    expect(pk!.counter).toBe(7);
    expect(pk!.lastUsedAt).not.toBeNull();
    const again = await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-md' } as never });
    expect(again).toEqual({ ok: false, reason: 'INVALID' });
  });

  it('refuses an unknown credential, a failed check and an inactive person', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await register(s.id, 'cred-x');
    let { challengeId } = await startPasskeyLogin(t.db, cfg);
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'nope' } as never })).toEqual({ ok: false, reason: 'INVALID' });
    ({ challengeId } = await startPasskeyLogin(t.db, cfg));
    vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({ verified: false, authenticationInfo: { newCounter: 0 } } as never);
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-x' } as never })).toEqual({ ok: false, reason: 'INVALID' });
    await t.db.update(staff).set({ active: false }).where(eq(staff.id, s.id));
    ({ challengeId } = await startPasskeyLogin(t.db, cfg));
    expect(await finishPasskeyLogin(t.db, cfg, { challengeId, response: { id: 'cred-x' } as never })).toEqual({ ok: false, reason: 'INVALID' });
  });
});
```

Run: `pnpm vitest run --project platform`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement the service**

`packages/modules/platform/src/auth/passkeys.ts`:
```ts
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransportFuture, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, authChallenges, desc, eq, gt, passkeys, staff, type Db } from '@mmgc/db';
import { recordAudit } from '../audit';
import { NotFoundError, ValidationError } from '../errors';
import { requiresMfa } from '../permissions';
import type { LoginResult } from './login';
import { createSession, rolesOf } from './sessions';

export interface WebAuthnConfig {
  rpId: string;
  rpName: string;
  origin: string;
}

const CHALLENGE_MS = 5 * 60_000;
const REGISTER = 'passkey-register';
const LOGIN = 'passkey-login';

export async function listPasskeys(db: Db, staffId: string) {
  return db
    .select({ id: passkeys.id, deviceName: passkeys.deviceName, createdAt: passkeys.createdAt, lastUsedAt: passkeys.lastUsedAt })
    .from(passkeys)
    .where(eq(passkeys.staffId, staffId))
    .orderBy(desc(passkeys.createdAt));
}

export async function removePasskey(db: Db, staffId: string, passkeyId: string): Promise<void> {
  const removed = await db
    .delete(passkeys)
    .where(and(eq(passkeys.id, passkeyId), eq(passkeys.staffId, staffId)))
    .returning({ id: passkeys.id });
  if (removed.length) {
    await recordAudit(db, { actorStaffId: staffId, action: 'auth.passkey_removed', entityType: 'staff', entityId: staffId });
  }
}

export async function startPasskeyRegistration(db: Db, cfg: WebAuthnConfig, staffId: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const [s] = await db.select().from(staff).where(eq(staff.id, staffId));
  if (!s || !s.active) throw new NotFoundError();
  const existing = await db.select({ id: passkeys.id, transports: passkeys.transports }).from(passkeys).where(eq(passkeys.staffId, staffId));
  const options = await generateRegistrationOptions({
    rpName: cfg.rpName,
    rpID: cfg.rpId,
    userName: s.mobile,
    userDisplayName: s.name,
    userID: new TextEncoder().encode(s.id),
    attestationType: 'none',
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports as AuthenticatorTransportFuture[] })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  await db.delete(authChallenges).where(and(eq(authChallenges.staffId, staffId), eq(authChallenges.purpose, REGISTER)));
  await db.insert(authChallenges).values({
    purpose: REGISTER, challenge: options.challenge, staffId, expiresAt: new Date(Date.now() + CHALLENGE_MS),
  });
  return options;
}

export async function finishPasskeyRegistration(
  db: Db,
  cfg: WebAuthnConfig,
  input: { staffId: string; response: RegistrationResponseJSON; deviceName: string },
): Promise<void> {
  const [ch] = await db
    .select()
    .from(authChallenges)
    .where(and(eq(authChallenges.staffId, input.staffId), eq(authChallenges.purpose, REGISTER), gt(authChallenges.expiresAt, new Date())))
    .orderBy(desc(authChallenges.createdAt))
    .limit(1);
  if (!ch) throw new ValidationError('That took too long. Please try adding this device again.');
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: cfg.origin,
      expectedRPID: cfg.rpId,
      requireUserVerification: true,
    });
  } catch {
    throw new ValidationError('This device could not be added. Please try again.');
  } finally {
    await db.delete(authChallenges).where(eq(authChallenges.id, ch.id));
  }
  if (!verification.verified || !verification.registrationInfo) {
    throw new ValidationError('This device could not be added. Please try again.');
  }
  const { credential } = verification.registrationInfo;
  await db.insert(passkeys).values({
    id: credential.id,
    staffId: input.staffId,
    publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter,
    transports: credential.transports ?? [],
    deviceName: input.deviceName.trim().slice(0, 60) || 'Device',
  });
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.passkey_added', entityType: 'staff', entityId: input.staffId });
}

export async function startPasskeyLogin(db: Db, cfg: WebAuthnConfig): Promise<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: 'required', allowCredentials: [] });
  const [row] = await db
    .insert(authChallenges)
    .values({ purpose: LOGIN, challenge: options.challenge, expiresAt: new Date(Date.now() + CHALLENGE_MS) })
    .returning({ id: authChallenges.id });
  return { challengeId: row!.id, options };
}

export async function finishPasskeyLogin(
  db: Db,
  cfg: WebAuthnConfig,
  input: { challengeId: string; response: AuthenticationResponseJSON; ip?: string | null; userAgent?: string | null },
  now = new Date(),
): Promise<LoginResult> {
  const invalid = { ok: false as const, reason: 'INVALID' as const };
  if (!/^[0-9a-f-]{36}$/i.test(input.challengeId)) return invalid;
  // Single use: delete the challenge whatever happens next.
  const [ch] = await db
    .delete(authChallenges)
    .where(and(eq(authChallenges.id, input.challengeId), eq(authChallenges.purpose, LOGIN), gt(authChallenges.expiresAt, now)))
    .returning();
  if (!ch) return invalid;
  const [pk] = await db.select().from(passkeys).where(eq(passkeys.id, String(input.response?.id ?? ''))).limit(1);
  if (!pk) return invalid;
  const [s] = await db.select().from(staff).where(eq(staff.id, pk.staffId)).limit(1);
  if (!s || !s.active) return invalid;
  if (s.lockedUntil && s.lockedUntil > now) return { ok: false, reason: 'LOCKED', lockedUntil: s.lockedUntil };
  let verified = false;
  let newCounter = pk.counter;
  try {
    const v = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: cfg.origin,
      expectedRPID: cfg.rpId,
      credential: {
        id: pk.id,
        publicKey: new Uint8Array(Buffer.from(pk.publicKey, 'base64url')),
        counter: pk.counter,
        transports: pk.transports as AuthenticatorTransportFuture[],
      },
      requireUserVerification: true,
    });
    verified = v.verified;
    newCounter = v.authenticationInfo.newCounter;
  } catch {
    verified = false;
  }
  if (!verified) return invalid;
  await db.update(passkeys).set({ counter: newCounter, lastUsedAt: now }).where(eq(passkeys.id, pk.id));
  const roles = await rolesOf(db, s.id);
  const token = await createSession(db, s.id, { mfaVerified: true, ip: input.ip, userAgent: input.userAgent }, now);
  await recordAudit(db, { actorStaffId: s.id, action: 'auth.login_passkey', entityType: 'staff', entityId: s.id, ip: input.ip });
  return {
    ok: true, token, staffId: s.id, mfaRequired: requiresMfa(roles), mfaEnrolled: s.totpEnabledAt !== null, mustChangePin: s.pinIsStarter,
  };
}
```

Append to `packages/modules/platform/src/auth/index.ts`:
```ts
export * from './passkeys';
```

Run: `pnpm vitest run --project platform`
Expected: PASS.

- [ ] **Step 4: Web — RP config, actions, login button**

`apps/web/src/server/webauthn.ts`:
```ts
import 'server-only';
import type { WebAuthnConfig } from '@mmgc/platform';
import { env } from './env';

export const webAuthnConfig = (): WebAuthnConfig => ({
  rpId: env('WEBAUTHN_RP_ID'),
  rpName: 'MMGC-360',
  origin: env('APP_ORIGIN'),
});
```

Append to `apps/web/src/app/(auth)/login/actions.ts`:
```ts
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { finishPasskeyLogin, startPasskeyLogin } from '@mmgc/platform';
import { webAuthnConfig } from '@/server/webauthn';

export async function startPasskeyLoginAction() {
  return startPasskeyLogin(getDb(), webAuthnConfig());
}

export async function finishPasskeyLoginAction(challengeId: string, response: AuthenticationResponseJSON): Promise<ActionState> {
  const t = await getTranslations('auth');
  const { ip, userAgent } = await getRequestInfo();
  const r = await finishPasskeyLogin(getDb(), webAuthnConfig(), { challengeId, response, ip, userAgent });
  if (!r.ok) {
    return { status: 'error', message: r.reason === 'LOCKED' ? t('locked', { time: timeFmt.format(r.lockedUntil) }) : t('passkeyFailed') };
  }
  await setSessionCookie(r.token);
  if (r.mustChangePin) redirect('/account/pin');
  redirect('/');
}
```
Merge these imports into the existing import block at the top of the file. A `'use server'` file must not have imports in the middle.

`apps/web/src/app/(auth)/login/passkey-button.tsx`:
```tsx
'use client';
import { useEffect, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { Alert, Button } from '@mmgc/ui';
import { finishPasskeyLoginAction, startPasskeyLoginAction } from './actions';

export function PasskeyButton() {
  const t = useTranslations('auth');
  const [supported, setSupported] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useEffect(() => setSupported(browserSupportsWebAuthn()), []);
  if (!supported) return null;
  const run = () =>
    startTransition(async () => {
      setError(null);
      try {
        const { challengeId, options } = await startPasskeyLoginAction();
        const response = await startAuthentication({ optionsJSON: options });
        const r = await finishPasskeyLoginAction(challengeId, response);
        if (r?.status === 'error') setError(r.message);
      } catch {
        setError(t('passkeyFailed'));
      }
    });
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-line" />{t('orUsePasskey')}<span className="h-px flex-1 bg-line" /></div>
      <Button variant="secondary" className="w-full" onClick={run} disabled={pending}>{t('passkeySignIn')}</Button>
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}
```

In `apps/web/src/app/(auth)/login/page.tsx`, import `PasskeyButton` and render `<PasskeyButton />` directly below `<LoginForm next={next ?? ''} />`.

- [ ] **Step 5: My account page with passkeys**

`apps/web/src/app/(app)/account/actions.ts`:
```ts
'use server';
import { revalidatePath } from 'next/cache';
import { getTranslations } from 'next-intl/server';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { finishPasskeyRegistration, removePasskey, startPasskeyRegistration } from '@mmgc/platform';
import type { ActionState } from '@/lib/action-state';
import { runAction, str } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { webAuthnConfig } from '@/server/webauthn';

export async function startPasskeyRegistrationAction() {
  const user = await requireUser();
  return startPasskeyRegistration(getDb(), webAuthnConfig(), user.staff.id);
}

export async function finishPasskeyRegistrationAction(response: RegistrationResponseJSON, deviceName: string): Promise<ActionState> {
  const user = await requireUser();
  const t = await getTranslations('account');
  return runAction(async () => {
    await finishPasskeyRegistration(getDb(), webAuthnConfig(), { staffId: user.staff.id, response, deviceName });
    revalidatePath('/account');
    return { message: t('passkeyAdded') };
  });
}

export async function removePasskeyAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const t = await getTranslations('account');
  return runAction(async () => {
    await removePasskey(getDb(), user.staff.id, str(fd, 'id'));
    revalidatePath('/account');
    return { message: t('passkeyRemoved') };
  });
}
```

`apps/web/src/app/(app)/account/passkeys.tsx`:
```tsx
'use client';
import { useActionState, useEffect, useState, useTransition } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import { Alert, Button, Field, Input } from '@mmgc/ui';
import { IDLE } from '@/lib/action-state';
import { finishPasskeyRegistrationAction, removePasskeyAction, startPasskeyRegistrationAction } from './actions';

export function Passkeys({ items }: { items: { id: string; deviceName: string; lastUsedAt: string | null }[] }) {
  const t = useTranslations('account');
  const tc = useTranslations('common');
  const format = useFormatter();
  const [supported, setSupported] = useState(true);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [removed, removeAction] = useActionState(removePasskeyAction, IDLE);
  useEffect(() => setSupported(browserSupportsWebAuthn()), []);

  const add = () =>
    startTransition(async () => {
      setMsg(null);
      try {
        const options = await startPasskeyRegistrationAction();
        const response = await startRegistration({ optionsJSON: options });
        const r = await finishPasskeyRegistrationAction(response, name);
        setMsg(r.status === 'error' ? { tone: 'danger', text: r.message } : { tone: 'ok', text: t('passkeyAdded') });
        if (r.status === 'ok') setName('');
      } catch {
        setMsg({ tone: 'danger', text: t('passkeyUnsupported') });
      }
    });

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{t('passkeysIntro')}</p>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{t('noPasskeys')}</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {items.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div>
                <p className="font-medium">{p.deviceName}</p>
                <p className="text-xs text-muted">{p.lastUsedAt ? t('lastUsed', { when: format.relativeTime(new Date(p.lastUsedAt)) }) : t('neverUsed')}</p>
              </div>
              <form action={removeAction}>
                <input type="hidden" name="id" value={p.id} />
                <Button type="submit" variant="ghost" size="sm">{t('removePasskey')}</Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      {removed.status === 'ok' && <Alert tone="ok">{removed.message}</Alert>}
      {supported ? (
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t('deviceName')} htmlFor="pk-name" className="flex-1">
            <Input id="pk-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('devicePlaceholder')} />
          </Field>
          <Button onClick={add} disabled={pending}>{pending ? tc('saving') : t('addPasskey')}</Button>
        </div>
      ) : (
        <Alert tone="info">{t('passkeyUnsupported')}</Alert>
      )}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
    </div>
  );
}
```

`apps/web/src/app/(app)/account/page.tsx`:
```tsx
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listPasskeys } from '@mmgc/platform';
import { Badge, Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { Passkeys } from './passkeys';

export default async function AccountPage() {
  const user = await requireUser();
  const t = await getTranslations();
  const items = await listPasskeys(getDb(), user.staff.id);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('account.profileTitle')} subtitle={`${user.staff.name} · ${user.staff.mobile}`} />
      <Card>
        <CardHeader title={t('staff.roles')} />
        <CardBody className="flex flex-wrap gap-2">
          {user.roles.map((r) => <Badge key={r} tone="navy">{t(`roles.${r}`)}</Badge>)}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('account.changePin')} actions={<Link href="/account/pin" className={buttonClass('secondary', 'sm')}>{t('account.changePin')}</Link>} />
        <CardBody>
          <p className="text-sm">
            {t('account.twoStep')}: {user.staff.totpEnabled ? <Badge tone="ok">{t('account.twoStepOn')}</Badge> : <Badge>{t('account.twoStepOff')}</Badge>}
          </p>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('account.passkeysTitle')} />
        <CardBody>
          <Passkeys items={items.map((p) => ({ id: p.id, deviceName: p.deviceName, lastUsedAt: p.lastUsedAt?.toISOString() ?? null }))} />
        </CardBody>
      </Card>
    </div>
  );
}
```

Note: `/account/pin` lives in the `(auth)` group (no shell) and `/account` lives in `(app)`. The paths do not collide.

- [ ] **Step 6: E2E with a virtual authenticator**

`apps/web/e2e/passkey.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';

test('add this device, then sign in with fingerprint / Face ID — no PIN, no code', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Virtual authenticator needs Chromium');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  await loginAs(page, E2E.md2);
  await page.goto('/account');
  await page.getByLabel('Device name').fill('Karthik laptop');
  await page.getByRole('button', { name: 'Add this device' }).click();
  await expect(page.getByText('This device can now sign you in.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Karthik laptop')).toBeVisible();

  await logout(page);
  await page.getByRole('button', { name: 'Sign in with fingerprint / Face ID' }).click();
  await page.waitForURL((u) => u.pathname === '/');
  await expect(page.getByRole('heading', { name: 'My actions' })).toBeVisible();
});
```

Run: `pnpm test:e2e -- passkey.spec.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "feat(auth): fingerprint / Face ID sign-in with passkeys

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 18: Background worker — heartbeat, clean-up, nightly backups, restore drill

**Files:**
- Create:
  - `packages/db/src/schema/system.ts` + generated `drizzle/0008_system.sql`
  - `packages/modules/platform/src/storage.ts`
  - `apps/worker/{package.json,tsconfig.json,vitest.config.ts}`
  - `apps/worker/src/{index.ts,backup-now.ts,restore-drill.ts}`
  - `apps/worker/src/jobs/{heartbeat.ts,cleanup.ts,backup.ts}`
- Modify:
  - `packages/db/src/schema/index.ts`
  - `packages/modules/platform/src/index.ts`
  - `apps/web/src/app/api/health/route.ts`
- Test: `apps/worker/src/jobs/{heartbeat,cleanup,backup}.test.ts`

**Interfaces:**
- Produces:
  - **Table:** `workerHeartbeats` { name (pk), beatAt, info (jsonb) }
  - **Storage helpers** (`@mmgc/platform`):
    - `s3FromEnv(): S3Client`
    - `ensureBucket(s3, bucket)`
    - `uploadStream(s3, bucket, key, body: Readable, contentType?)`
    - `listObjects(s3, bucket, prefix): Promise<{ key: string; lastModified: Date; size: number }[]>`
    - `deleteObjects(s3, bucket, keys: string[])`
    - `downloadToFile(s3, bucket, key, path)`
  - **Worker jobs:**
    - `beat(db, name?)`
    - `cleanupAuth(db, now?): Promise<{ sessions: number; challenges: number }>`
    - `interface BackupStore { upload(key, body: Readable): Promise<void>; list(prefix): Promise<{ key; lastModified }[]>; remove(keys): Promise<void> }`
    - `runBackup({ databaseUrl, store, now?, retainDays?, pgDump? }): Promise<{ key: string; bytes: number; pruned: number }>`
  - **Health:** `GET /api/health` → `{ ok, db, worker: { status: 'ok'|'stale'|'unknown', lastBeatAt } }`

- [ ] **Step 1: Heartbeat table**

`packages/db/src/schema/system.ts`:
```ts
import { jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const workerHeartbeats = pgTable('worker_heartbeats', {
  name: text('name').primaryKey(),
  beatAt: timestamp('beat_at', { withTimezone: true, mode: 'date' }).notNull(),
  info: jsonb('info'),
});
```

Append `export * from './system';` to `packages/db/src/schema/index.ts`, then run:
`pnpm --filter @mmgc/db exec drizzle-kit generate --name=system`

- [ ] **Step 2: Worker package**

`apps/worker/package.json`:
```json
{
  "name": "@mmgc/worker",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "tsx src/index.ts",
    "backup:now": "tsx src/backup-now.ts",
    "restore-drill": "tsx src/restore-drill.ts",
    "typecheck": "tsc --noEmit -p tsconfig.json"
  }
}
```

Run:
```bash
pnpm --filter @mmgc/worker add pg-boss@~10.4 tsx @mmgc/db@workspace:* @mmgc/platform@workspace:* @aws-sdk/client-s3 @aws-sdk/lib-storage pg
pnpm --filter @mmgc/platform add @aws-sdk/client-s3 @aws-sdk/lib-storage
```

`apps/worker/tsconfig.json`:
```json
{ "extends": "../../tsconfig.base.json", "include": ["src"] }
```

`apps/worker/vitest.config.ts`:
```ts
import { defineProject } from 'vitest/config';
import { DB_GLOBAL_SETUP, TEST_ENV } from '../../vitest.shared';

export default defineProject({
  test: { name: 'worker', environment: 'node', globalSetup: [DB_GLOBAL_SETUP], env: TEST_ENV, testTimeout: 60_000, hookTimeout: 60_000 },
});
```

- [ ] **Step 3: Write the failing job tests**

`apps/worker/src/jobs/heartbeat.test.ts`:
```ts
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { workerHeartbeats } from '@mmgc/db';
import { beat } from './heartbeat';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('upserts one row per worker name', async () => {
  await beat(t.db);
  await beat(t.db);
  const rows = await t.db.select().from(workerHeartbeats);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.name).toBe('worker');
  expect(Date.now() - rows[0]!.beatAt.getTime()).toBeLessThan(10_000);
});
```

`apps/worker/src/jobs/cleanup.test.ts`:
```ts
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { authChallenges, sessions } from '@mmgc/db';
import { makeStaff } from '@mmgc/platform/testing';
import { cleanupAuth } from './cleanup';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

it('removes sessions expired or revoked over 7 days ago and expired challenges only', async () => {
  const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
  const now = new Date('2026-11-27T00:00:00Z');
  const day = 86_400_000;
  await t.db.insert(sessions).values([
    { id: 'old-expired', staffId: s.id, expiresAt: new Date(now.getTime() - 8 * day) },
    { id: 'old-revoked', staffId: s.id, expiresAt: new Date(now.getTime() + day), revokedAt: new Date(now.getTime() - 9 * day) },
    { id: 'recent-expired', staffId: s.id, expiresAt: new Date(now.getTime() - 2 * day) },
    { id: 'live', staffId: s.id, expiresAt: new Date(now.getTime() + day) },
  ]);
  await t.db.insert(authChallenges).values([
    { purpose: 'passkey-login', challenge: 'a', expiresAt: new Date(now.getTime() - 60_000) },
    { purpose: 'passkey-login', challenge: 'b', expiresAt: new Date(now.getTime() + 60_000) },
  ]);
  expect(await cleanupAuth(t.db, now)).toEqual({ sessions: 2, challenges: 1 });
  expect((await t.db.select({ id: sessions.id }).from(sessions)).map((r) => r.id).sort()).toEqual(['live', 'recent-expired']);
});
```

`apps/worker/src/jobs/backup.test.ts`:
```ts
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Readable } from 'node:stream';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { runBackup, type BackupStore } from './backup';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

function memoryStore(existing: { key: string; lastModified: Date }[] = []) {
  const files = new Map<string, Buffer>();
  const removed: string[] = [];
  const store: BackupStore = {
    async upload(key: string, body: Readable) {
      const chunks: Buffer[] = [];
      for await (const c of body) chunks.push(Buffer.from(c));
      files.set(key, Buffer.concat(chunks));
    },
    async list() { return existing; },
    async remove(keys) { removed.push(...keys); },
  };
  return { store, files, removed };
}

it('streams a custom-format pg_dump and prunes backups older than 30 days', async () => {
  const now = new Date('2026-11-27T19:30:00Z');
  const { store, files, removed } = memoryStore([
    { key: 'daily/2026-10-01/old.dump', lastModified: new Date('2026-10-01T00:00:00Z') },
    { key: 'daily/2026-11-20/recent.dump', lastModified: new Date('2026-11-20T00:00:00Z') },
  ]);
  const r = await runBackup({ databaseUrl: t.url, store, now, retainDays: 30 });
  expect(r.key).toMatch(/^daily\/2026-11-27\/mmgc-2026-11-27T19-30-00-000Z\.dump$/);
  const dump = files.get(r.key)!;
  expect(dump.subarray(0, 5).toString()).toBe('PGDMP');
  expect(r.bytes).toBe(dump.length);
  expect(removed).toEqual(['daily/2026-10-01/old.dump']);
  expect(r.pruned).toBe(1);
});

it('fails loudly and removes the partial file when pg_dump fails', async () => {
  const { store, files, removed } = memoryStore();
  const bad = t.url.replace(/\/[^/]+$/, '/does_not_exist');
  await expect(runBackup({ databaseUrl: bad, store })).rejects.toThrow(/pg_dump failed/);
  expect([...files.keys()].every((k) => removed.includes(k))).toBe(true);
});
```

Run: `pnpm vitest run --project worker`
Expected: FAIL (modules missing). The backup test needs `pg_dump` 17 or newer on PATH. On Ubuntu: `sudo apt-get install postgresql-client-17` (PGDG); this machine already has 18.

- [ ] **Step 4: Implement the jobs and storage**

`apps/worker/src/jobs/heartbeat.ts`:
```ts
import { workerHeartbeats, type Db } from '@mmgc/db';

export async function beat(db: Db, name = 'worker'): Promise<void> {
  const now = new Date();
  await db
    .insert(workerHeartbeats)
    .values({ name, beatAt: now, info: { pid: process.pid } })
    .onConflictDoUpdate({ target: workerHeartbeats.name, set: { beatAt: now, info: { pid: process.pid } } });
}
```

`apps/worker/src/jobs/cleanup.ts`:
```ts
import { authChallenges, lt, or, sessions, type Db } from '@mmgc/db';

/** Sessions are not audit records; keep a week of history, then delete. */
export async function cleanupAuth(db: Db, now = new Date()): Promise<{ sessions: number; challenges: number }> {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const s = await db
    .delete(sessions)
    .where(or(lt(sessions.expiresAt, weekAgo), lt(sessions.revokedAt, weekAgo)))
    .returning({ id: sessions.id });
  const c = await db.delete(authChallenges).where(lt(authChallenges.expiresAt, now)).returning({ id: authChallenges.id });
  return { sessions: s.length, challenges: c.length };
}
```

`apps/worker/src/jobs/backup.ts`:
```ts
import { spawn } from 'node:child_process';
import { PassThrough, type Readable } from 'node:stream';

export interface BackupStore {
  upload(key: string, body: Readable): Promise<void>;
  list(prefix: string): Promise<{ key: string; lastModified: Date }[]>;
  remove(keys: string[]): Promise<void>;
}

/** Streams pg_dump (custom format) to the store, then prunes old backups. */
export async function runBackup(opts: {
  databaseUrl: string;
  store: BackupStore;
  now?: Date;
  retainDays?: number;
  pgDump?: string;
}): Promise<{ key: string; bytes: number; pruned: number }> {
  const now = opts.now ?? new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const key = `daily/${now.toISOString().slice(0, 10)}/mmgc-${stamp}.dump`;

  // Keep the password out of the process list.
  const url = new URL(opts.databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = '';
  const child = spawn(opts.pgDump ?? 'pg_dump', ['--format=custom', '--no-owner', '--dbname', url.toString()], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PGPASSWORD: password },
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += String(d)));
  let bytes = 0;
  const body = new PassThrough();
  body.on('data', (c: Buffer) => (bytes += c.length));
  child.stdout.pipe(body);
  const exited = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });

  await opts.store.upload(key, body);
  const code = await exited;
  if (code !== 0) {
    await opts.store.remove([key]).catch(() => undefined);
    throw new Error(`pg_dump failed (exit ${code}): ${stderr.trim().slice(0, 500)}`);
  }

  const cutoff = new Date(now.getTime() - (opts.retainDays ?? 30) * 86_400_000);
  const old = (await opts.store.list('daily/')).filter((o) => o.lastModified < cutoff).map((o) => o.key);
  if (old.length) await opts.store.remove(old);
  return { key, bytes, pruned: old.length };
}
```

`packages/modules/platform/src/storage.ts`:
```ts
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import {
  CreateBucketCommand, DeleteObjectsCommand, GetObjectCommand, HeadBucketCommand, ListObjectsV2Command, S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

/** S3 in production (AWS Mumbai); MinIO locally when S3_ENDPOINT is set. */
export function s3FromEnv(): S3Client {
  const endpoint = process.env.S3_ENDPOINT || undefined;
  return new S3Client({
    region: process.env.S3_REGION ?? 'ap-south-1',
    endpoint,
    forcePathStyle: Boolean(endpoint),
    credentials: process.env.S3_ACCESS_KEY
      ? { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY ?? '' }
      : undefined,
  });
}

export async function ensureBucket(s3: S3Client, bucket: string): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

export async function uploadStream(s3: S3Client, bucket: string, key: string, body: Readable, contentType = 'application/octet-stream') {
  await new Upload({ client: s3, params: { Bucket: bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: process.env.S3_ENDPOINT ? undefined : 'AES256' } }).done();
}

export async function listObjects(s3: S3Client, bucket: string, prefix: string) {
  const out: { key: string; lastModified: Date; size: number }[] = [];
  let token: string | undefined;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of r.Contents ?? []) if (o.Key) out.push({ key: o.Key, lastModified: o.LastModified ?? new Date(0), size: o.Size ?? 0 });
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out;
}

export async function deleteObjects(s3: S3Client, bucket: string, keys: string[]) {
  for (let i = 0; i < keys.length; i += 1000) {
    await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })) } }));
  }
}

export async function downloadToFile(s3: S3Client, bucket: string, key: string, path: string) {
  const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  await pipeline(r.Body as Readable, createWriteStream(path));
}
```

Append `export * from './storage';` to `packages/modules/platform/src/index.ts`.

Run: `pnpm vitest run --project worker`
Expected: PASS.

- [ ] **Step 5: Worker entry point, manual backup and restore drill**

`apps/worker/src/s3-store.ts`:
```ts
import { deleteObjects, ensureBucket, listObjects, s3FromEnv, uploadStream } from '@mmgc/platform';
import type { BackupStore } from './jobs/backup';

export async function s3BackupStore(): Promise<BackupStore> {
  const s3 = s3FromEnv();
  const bucket = process.env.S3_BUCKET_BACKUPS ?? 'mmgc-backups';
  await ensureBucket(s3, bucket);
  return {
    upload: (key, body) => uploadStream(s3, bucket, key, body),
    list: (prefix) => listObjects(s3, bucket, prefix),
    remove: (keys) => deleteObjects(s3, bucket, keys),
  };
}
```

`apps/worker/src/index.ts`:
```ts
import PgBoss from 'pg-boss';
import { createDb } from '@mmgc/db';
import { recordAudit } from '@mmgc/platform';
import { cleanupAuth } from './jobs/cleanup';
import { beat } from './jobs/heartbeat';
import { runBackup } from './jobs/backup';
import { s3BackupStore } from './s3-store';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const { db, pool } = createDb(url, { max: 5 });
const boss = new PgBoss({ connectionString: url, schema: 'pgboss' });
boss.on('error', (e) => console.error('[worker] pg-boss error', e));

const TZ = { tz: 'Asia/Kolkata' };
const jobs: { name: string; cron: string; run: () => Promise<unknown> }[] = [
  { name: 'heartbeat', cron: '* * * * *', run: () => beat(db) },
  { name: 'auth-cleanup', cron: '30 2 * * *', run: () => cleanupAuth(db) },
  {
    name: 'nightly-backup',
    cron: '0 1 * * *',
    run: async () => {
      const r = await runBackup({ databaseUrl: url, store: await s3BackupStore() });
      await recordAudit(db, { actorStaffId: null, action: 'system.backup', entityType: 'backup', entityId: r.key, after: r });
      return r;
    },
  },
];

await boss.start();
for (const j of jobs) {
  await boss.createQueue(j.name);
  await boss.schedule(j.name, j.cron, null, TZ);
  await boss.work(j.name, async () => {
    const started = Date.now();
    const result = await j.run();
    console.log(`[worker] ${j.name} done in ${Date.now() - started} ms`, result ?? '');
  });
}
await beat(db);
console.log('[worker] started:', jobs.map((j) => `${j.name} (${j.cron})`).join(', '));

async function shutdown(signal: string) {
  console.log(`[worker] ${signal} received, stopping…`);
  await boss.stop({ graceful: true, timeout: 30_000 });
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
```

`apps/worker/src/backup-now.ts`:
```ts
import { runBackup } from './jobs/backup';
import { s3BackupStore } from './s3-store';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const r = await runBackup({ databaseUrl: url, store: await s3BackupStore() });
console.log(`Backup written: ${r.key} (${r.bytes} bytes); pruned ${r.pruned}.`);
```

`apps/worker/src/restore-drill.ts`:
```ts
/**
 * Proves backups work: downloads the newest backup, restores it into a scratch
 * database, counts key tables, then drops the scratch database.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { downloadToFile, listObjects, s3FromEnv } from '@mmgc/platform';

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
const s3 = s3FromEnv();
const bucket = process.env.S3_BUCKET_BACKUPS ?? 'mmgc-backups';
const newest = (await listObjects(s3, bucket, 'daily/')).sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime())[0];
if (!newest) throw new Error('No backups found');

const dir = mkdtempSync(path.join(tmpdir(), 'mmgc-drill-'));
const file = path.join(dir, 'backup.dump');
const scratch = 'mmgc_restore_drill';
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
try {
  await downloadToFile(s3, bucket, newest.key, file);
  await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${scratch}`);
  // Same admin credentials, different database.
  const scratchUrl = new URL(adminUrl);
  scratchUrl.pathname = `/${scratch}`;
  // pg_restore gets the URL without the password; the password goes in PGPASSWORD.
  const noPassword = new URL(scratchUrl);
  noPassword.password = '';
  const r = spawnSync('pg_restore', ['--no-owner', '--dbname', noPassword.toString(), file], {
    env: { ...process.env, PGPASSWORD: decodeURIComponent(scratchUrl.password) },
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`pg_restore failed: ${r.stderr}`);
  const c = new pg.Client({ connectionString: scratchUrl.toString() });
  await c.connect();
  const counts = await c.query(`SELECT (SELECT count(*) FROM staff) AS staff, (SELECT count(*) FROM audit_log) AS audit, (SELECT audit_verify()) AS broken`);
  await c.end();
  console.log(`Restore drill OK from ${newest.key}:`, counts.rows[0]);
} finally {
  await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`);
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
}
```

- [ ] **Step 6: Health reports the worker**

Replace `apps/web/src/app/api/health/route.ts`:
```ts
import { NextResponse } from 'next/server';
import { eq, sql, workerHeartbeats } from '@mmgc/db';
import { getDb } from '@/server/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const db = getDb();
  try {
    await db.execute(sql`SELECT 1`);
  } catch {
    return NextResponse.json({ ok: false, db: 'down' }, { status: 503 });
  }
  const [hb] = await db.select().from(workerHeartbeats).where(eq(workerHeartbeats.name, 'worker'));
  const ageMs = hb ? Date.now() - hb.beatAt.getTime() : null;
  const worker = { status: ageMs === null ? 'unknown' : ageMs < 180_000 ? 'ok' : 'stale', lastBeatAt: hb?.beatAt ?? null };
  return NextResponse.json({ ok: true, db: 'up', worker });
}
```

- [ ] **Step 7: Smoke-run locally**

Run:
```bash
docker compose up -d postgres minio
pnpm db:migrate
(set -a; . ./.env; set +a; pnpm --filter @mmgc/worker backup:now)
(set -a; . ./.env; set +a; pnpm --filter @mmgc/worker restore-drill)
```
Expected: `Backup written: daily/…dump`, then `Restore drill OK … broken: null`.

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "feat(worker): pg-boss worker with heartbeat, auth clean-up, nightly backups and restore drill

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 19: Docker images, full-stack compose, CI, and the Stage 1 gate (6 viewports + accessibility)

**Files:**
- Create:
  - `docker/web.Dockerfile`
  - `docker/worker.Dockerfile`
  - `.dockerignore`
  - `.github/workflows/ci.yml`
  - `README.md`
  - `apps/web/e2e/{auth.setup.ts,responsive.spec.ts,a11y.spec.ts}`
- Modify:
  - `docker-compose.yml` (app profile)
  - `apps/web/playwright.config.ts` (6 viewports)
  - `.gitignore` (`apps/web/e2e/.auth/`)

**Interfaces:**
- Produces:
  - `docker compose --profile app up -d --build`: postgres, minio, buckets, migrate, web (:3000), worker
  - Playwright projects:
    - `setup`
    - `phone-s` (360×740), `phone` (390×844), `tablet` (768×1024), `laptop-s` (1024×768), `laptop` (1440×900), `desktop` (1920×1080)
  - CI job `checks`

- [ ] **Step 1: Six-viewport Playwright config with a login setup project**

Replace `apps/web/playwright.config.ts`:
```ts
import { defineConfig, devices } from '@playwright/test';
import { E2E_PORT, E2E_SERVER_ENV } from './e2e/env';

const VIEWPORTS = {
  'phone-s': { width: 360, height: 740 },
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  'laptop-s': { width: 1024, height: 768 },
  laptop: { width: 1440, height: 900 },
  desktop: { width: 1920, height: 1080 },
} as const;

const MATRIX_SPECS = /(responsive|a11y)\.spec\.ts/;

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://localhost:${E2E_PORT}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/, use: { ...devices['Desktop Chrome'] } },
    // Functional journeys: once, on a laptop.
    {
      name: 'functional',
      testIgnore: [MATRIX_SPECS, /auth\.setup\.ts/],
      use: { ...devices['Desktop Chrome'], viewport: VIEWPORTS.laptop },
    },
    // Layout + accessibility on every screen size, signed in via storage state.
    ...Object.entries(VIEWPORTS).map(([name, viewport]) => ({
      name,
      testMatch: MATRIX_SPECS,
      dependencies: ['setup', 'functional'],
      use: { ...devices['Desktop Chrome'], viewport, hasTouch: viewport.width < 1024, storageState: 'e2e/.auth/md1.json' },
    })),
  ],
  webServer: {
    command: `pnpm build && pnpm exec next start --port ${E2E_PORT}`,
    url: `http://localhost:${E2E_PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: E2E_SERVER_ENV,
  },
});
```

Add `apps/web/e2e/.auth/` to `.gitignore`.

`apps/web/e2e/auth.setup.ts`:
```ts
import { test as setup } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

setup('sign in as MD once for the viewport matrix', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.context().storageState({ path: 'e2e/.auth/md1.json' });
});
```

- [ ] **Step 2: Responsive and accessibility specs**

`apps/web/e2e/responsive.spec.ts`:
```ts
import { expect, test } from '@playwright/test';

const PAGES = ['/', '/admin/staff', '/admin/settings', '/admin/schemes', '/admin/gold-rates', '/admin/audit', '/account', '/search?q=MD'];

for (const path of PAGES) {
  test(`no sideways scrolling on ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}

test('navigation fits the screen: sidebar on laptops, menu button on phones and tablets', async ({ page, viewport }) => {
  await page.goto('/');
  if (viewport!.width >= 1024) {
    await expect(page.getByRole('navigation', { name: 'Main' }).first()).toBeVisible();
  } else {
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
    await page.getByRole('button', { name: 'Close menu' }).click();
  }
});

test('staff list: table on wide screens, cards on phones; primary buttons are big enough to tap', async ({ page, viewport }) => {
  await page.goto('/admin/staff');
  const header = page.locator('thead').first();
  if (viewport!.width < 640) await expect(header).toBeHidden();
  else await expect(header).toBeVisible();
  const box = await page.getByRole('link', { name: 'Add staff' }).boundingBox();
  if (viewport!.width < 640) expect(box!.height).toBeGreaterThanOrEqual(44);
});
```

`apps/web/e2e/a11y.spec.ts`:
```ts
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const PAGES = ['/', '/admin/staff', '/admin/staff?open=new', '/admin/settings', '/admin/schemes', '/admin/gold-rates', '/admin/audit', '/account'];

async function seriousViolations(page: import('@playwright/test').Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length})`);
}

for (const path of PAGES) {
  test(`accessibility: ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).or(page.getByRole('dialog'))).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test('accessibility: login page', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto('/login');
  expect(await seriousViolations(page)).toEqual([]);
  await ctx.close();
});
```

- [ ] **Step 3: Run the full gate locally and fix anything it finds**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`
Expected: everything passes across `setup`, `functional` and all 6 viewport projects.

If axe reports colour-contrast issues, darken the failing token in `globals.css`; never suppress the rule. If a page overflows on phones, fix that page's layout (for example wrap long tables in `overflow-x-auto`, or move to `data-cards`).

- [ ] **Step 4: Docker images**

`.dockerignore`:
```
**/node_modules
**/.next
**/coverage
**/playwright-report
**/test-results
.git
.superpowers
client-material
docs
*.mp4
.env
.env.*
```

`docker/web.Dockerfile`:
```dockerfile
FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /app

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @mmgc/web build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "apps/web/server.js"]
```

`docker/worker.Dockerfile`:
```dockerfile
FROM node:22-alpine
RUN corepack enable && apk add --no-cache postgresql17-client
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile --filter "@mmgc/worker..." --filter "@mmgc/db..."
ENV NODE_ENV=production
USER node
CMD ["pnpm", "--filter", "@mmgc/worker", "start"]
```

Append to `docker-compose.yml` under `services:` (the existing `postgres` and `minio` stay as they are):
```yaml
  buckets:
    image: minio/mc:latest
    profiles: ["app"]
    depends_on: [minio]
    entrypoint: >
      /bin/sh -c "until mc alias set local http://minio:9000 mmgcminio mmgcminio-dev-secret; do sleep 1; done;
      mc mb -p local/mmgc-files local/mmgc-backups; exit 0"
  migrate:
    build: { context: ., dockerfile: docker/worker.Dockerfile }
    profiles: ["app"]
    depends_on: { postgres: { condition: service_healthy } }
    environment: { DATABASE_URL: "postgres://mmgc:mmgc@postgres:5432/mmgc" }
    command: ["pnpm", "--filter", "@mmgc/db", "migrate"]
  web:
    build: { context: ., dockerfile: docker/web.Dockerfile }
    profiles: ["app"]
    depends_on: { migrate: { condition: service_completed_successfully } }
    env_file: [.env]
    environment:
      DATABASE_URL: "postgres://mmgc:mmgc@postgres:5432/mmgc"
      S3_ENDPOINT: "http://minio:9000"
    ports: ["3000:3000"]
  worker:
    build: { context: ., dockerfile: docker/worker.Dockerfile }
    profiles: ["app"]
    depends_on: { migrate: { condition: service_completed_successfully }, buckets: { condition: service_completed_successfully } }
    env_file: [.env]
    environment:
      DATABASE_URL: "postgres://mmgc:mmgc@postgres:5432/mmgc"
      S3_ENDPOINT: "http://minio:9000"
```

Run:
```bash
docker compose --profile app up -d --build
sleep 20 && curl -s localhost:3000/api/health; echo
docker compose --profile app logs worker | tail -5
```
Expected: health shows `"db":"up"` and a `worker` status of `"ok"` within about a minute; the worker log lists its 3 schedules.

- [ ] **Step 5: CI**

`.github/workflows/ci.yml`:
```yaml
name: CI
on:
  push: { branches: [main] }
  pull_request:

concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }

jobs:
  checks:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    services:
      postgres:
        image: postgres:17-alpine
        env: { POSTGRES_USER: mmgc, POSTGRES_PASSWORD: mmgc, POSTGRES_DB: mmgc }
        ports: ["55432:5432"]
        options: >-
          --health-cmd "pg_isready -U mmgc" --health-interval 5s --health-timeout 3s --health-retries 20
    env:
      DATABASE_ADMIN_URL: postgres://mmgc:mmgc@localhost:55432/postgres
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - name: PostgreSQL 17 client (pg_dump for the backup test)
        run: |
          sudo apt-get install -y postgresql-common
          sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
          sudo apt-get install -y postgresql-client-17
          echo "/usr/lib/postgresql/17/bin" >> "$GITHUB_PATH"
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint
      - run: pnpm typecheck
      - run: pnpm test
      - run: pnpm --filter @mmgc/web exec playwright install --with-deps chromium
      - run: pnpm test:e2e
      - if: failure()
        uses: actions/upload-artifact@v4
        with: { name: playwright-report, path: apps/web/playwright-report, retention-days: 7 }
```

- [ ] **Step 6: README**

`README.md`:
````markdown
# MMGC-360 — Gold Finance ERP

Built by DigitalVetri for Max O Max Gold Consulting (MMGC).

- **Design spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md`
- **Plans:** `docs/superpowers/plans/`
- **References:** `docs/reference/`

## Run it locally

```bash
corepack enable
pnpm install
cp .env.example .env    # set APP_ENCRYPTION_KEY (command inside the file)
ln -s ../../.env apps/web/.env
pnpm services:up        # Postgres + MinIO in Docker
pnpm db:migrate
SEED_MD_MOBILE=98xxxxxxxx SEED_MD_NAME="Your Name" pnpm db:seed   # prints the first MD's starter PIN
pnpm dev                # http://localhost:3000
```

## Quality gate

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e
```

- **Unit and integration tests:** they run against a real Postgres. Each test file gets its own database.
- **E2E:** runs the production build on port 3100 against a throwaway `mmgc_e2e` database. It covers 6 screen sizes and the axe accessibility rules.

## Full stack in Docker

```bash
docker compose --profile app up -d --build   # web on :3000, worker, Postgres, MinIO
```

## Backups

- **Schedule:** the worker takes a `pg_dump` every night at 01:00 IST and keeps 30 days in the `mmgc-backups` bucket.
- **Manual commands:**
  - `pnpm --filter @mmgc/worker backup:now`: take a backup now.
  - `pnpm --filter @mmgc/worker restore-drill`: restore the newest backup into a scratch database, check it, then drop it. Run this monthly.

## Layout

| Path | What it holds |
|---|---|
| `apps/web` | Next.js app: screens and server actions |
| `apps/worker` | Background jobs |
| `packages/domain` | Pure business maths (money in paise, gold in mg) |
| `packages/db` | Schema, migrations, test-database harness |
| `packages/modules/*` | Business modules (`platform`, `lending`, …) |
| `packages/ui` | Design-system components |
````

- [ ] **Step 7: Final commit and push**

```bash
git add -A
git commit -m "chore: Docker images, CI, 6-viewport and accessibility gate, README

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
git push
```
Then check that the GitHub Actions run for this push is green: `gh run watch`.

---

## Self-review notes (1D)

**Spec coverage:**
- Fingerprint / Face ID unlock: Task 17
- Worker for scheduled work: Task 18
- Daily backups with a restore drill: Task 18
- Health checks: Tasks 12/18
- Portable Docker (VPS now, AWS later): Task 19
- Separate dev/test/live: `.env` per environment plus the throwaway E2E DB
- Screens tested at 6 sizes: Task 19
- Accessibility on every release: Task 19 + CI
- Evidence for the gate: CI artifacts

Stage 1 is complete when Task 19 Step 7's CI run is green.
