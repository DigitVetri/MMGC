# Stage 1B — Auth, Staff, Org, Settings, Schemes & Gold Rates Services — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the server-side services for Stage 1, all tested against real Postgres:
- audit recording
- PIN login with lockout
- sessions
- TOTP 2FA
- PIN change
- staff and org administration
- versioned settings
- versioned schemes
- two-person gold-rate approval

**Architecture:**
- Services are plain async functions taking `(db, actor, input)`.
  - They check permissions with `assertCan`.
  - They validate untrusted input with Zod via `parseInput`.
  - They write the change and its audit record in the same transaction.
- Append-only tables (`settings`, `scheme_versions`) are guarded by the `forbid_mutation()` trigger from 1A.

**Tech Stack:** as 1A, plus `@node-rs/argon2@^2` (PIN hashing) and `otplib@12` (TOTP).

**Prerequisite:** Stage 1A is complete and its tests are green.

## Global Constraints

Same as Stage 1A (copy kept short; the full list is in `2026-11-27-stage1a-repo-domain-db.md`):

**Money, weight and rates**
- Money is `bigint` paise.
- Weight is integer mg.
- Rates are integer bps.

**Security and data**
- Never audit or log PINs, TOTP secrets or session tokens.
- Session tokens are stored only as sha256.
- Append-only tables reject UPDATE/DELETE.
- Two-person rule: use `assertDifferentPeople`.

**Code conventions**
- Import Drizzle operators from `@mmgc/db`, never from `drizzle-orm`.
- User-facing messages are plain English and tell the user what to do.

**Versions and commits**
- Pinned: `otplib@12`, `vitest@3.2`, `typescript@5.9`.
- Commit after each task. End every commit message with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`

---

## File map (this part)

```
packages/modules/platform/src/
  crypto.ts            AES-256-GCM secret encryption, sha256, random tokens
  audit.ts             recordAudit, listAudit, verifyAuditChain
  auth/pin.ts          PIN rules, argon2 hash/verify, starter PIN
  auth/sessions.ts     AUTH constants, createSession, getSessionContext, revoke*
  auth/login.ts        loginWithPin, registerFailure
  auth/totp.ts         TOTP helpers (otplib)
  auth/mfa.ts          begin/confirm TOTP enrollment, verifySessionMfa, changePin
  auth/index.ts
  staff.ts             staff administration
  org.ts               branches and concerns
  settings/registry.ts SETTINGS definitions (Zod + defaults)
  settings/service.ts  getSetting, listSettings, updateSetting, settingHistory
  testing/fixtures.ts  seedBranch, seedConcern, makeStaff (tests only)
packages/db/src/schema/settings.ts, lending.ts   (+ migrations 0004..0007)
packages/modules/lending/
  src/schemes.ts       createScheme, addSchemeVersion, setSchemeActive, listSchemes, getScheme
  src/gold-rates.ts    proposeGoldRate, decideGoldRate, currentGoldRates, listGoldRates, pendingGoldRatesFor
```

---

### Task 7: Crypto, audit service, PIN hashing, sessions and PIN login with lockout

**Files:**
- Create:
  - `packages/modules/platform/src/crypto.ts`
  - `packages/modules/platform/src/audit.ts`
  - `packages/modules/platform/src/auth/pin.ts`
  - `packages/modules/platform/src/auth/sessions.ts`
  - `packages/modules/platform/src/auth/login.ts`
  - `packages/modules/platform/src/auth/index.ts`
  - `packages/modules/platform/src/testing/fixtures.ts`
- Modify:
  - `packages/modules/platform/src/index.ts`
  - `packages/modules/platform/package.json` (exports `./testing`)
- Test:
  - `packages/modules/platform/src/crypto.test.ts`
  - `packages/modules/platform/src/audit.test.ts`
  - `packages/modules/platform/src/auth/login.test.ts`

**Interfaces:**
- Consumes: `auditLog`, `staff`, `staffRoles`, `sessions`, `branches`, `concerns` and operators from `@mmgc/db`; `normalizeMobile`, `Role`, `Department` from `@mmgc/domain`; `requiresMfa`, `Actor` from Task 6.
- Produces:
  - **Crypto:**
    - `encryptSecret(plain: string): string`
    - `decryptSecret(payload: string): string`
    - `sha256Hex(s: string): string`
    - `randomToken(bytes?: number): string`
  - **Audit:**
    - `interface AuditEntryInput { actorStaffId: string|null; action: string; entityType: string; entityId?: string|null; before?: unknown; after?: unknown; reason?: string|null; ip?: string|null }`
    - `recordAudit(db: DbOrTx, e: AuditEntryInput): Promise<void>`
    - `toAuditJson(v: unknown): unknown`
    - `interface AuditRow`
    - `listAudit(db, filter?: { entityType?; entityId?; actorStaffId?; actionPrefix?; beforeSeq?: bigint; limit? }): Promise<AuditRow[]>`
    - `verifyAuditChain(db): Promise<bigint|null>`
  - **PIN:**
    - `validateNewPin(pin: string): string | null`
    - `hashPin(pin): Promise<string>`
    - `verifyPin(hash, pin): Promise<boolean>`
    - `generateStarterPin(): string`
  - **Sessions:**
    - `AUTH = { maxFailures: 5, lockMinutes: 15, sessionAbsoluteHours: 12, sessionIdleMinutes: 120 }`
    - `rolesOf(db, staffId): Promise<Role[]>`
    - `createSession(db, staffId, { mfaVerified, ip?, userAgent? }, now?): Promise<string>` (returns the token)
    - `interface SessionContext { sessionId; staff: SessionStaff; roles: Role[]; mfaVerified; mfaRequired }`
    - `getSessionContext(db, token, now?): Promise<SessionContext|null>`
    - `actorFromSession(ctx): Actor`
    - `markSessionMfaVerified(db, sessionId)`
    - `revokeSession(db, token)`
    - `revokeAllSessions(db, staffId, exceptSessionId?)`
  - **Login:**
    - `loginWithPin(db, { mobile, pin, ip?, userAgent? }, now?): Promise<LoginResult>`
    - `registerFailure(db, staffId, now, ip)`
  - **Test fixtures** (`@mmgc/platform/testing`):
    - `seedBranch(db, code?)`
    - `seedConcern(db, code?)`
    - `makeStaff(db, { roles, pin?, starter?, totpSecret?, name?, active? }): Promise<TestStaff>`
    - `interface TestStaff { id; mobile; pin; actor: Actor }`

- [ ] **Step 1: Add dependency and test export**

Run: `pnpm --filter @mmgc/platform add @node-rs/argon2@^2 otplib@~12.0.1`

In `packages/modules/platform/package.json`, set:
```json
"exports": { ".": "./src/index.ts", "./testing": "./src/testing/fixtures.ts" }
```

- [ ] **Step 2: Write the failing tests**

`packages/modules/platform/src/crypto.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from './crypto';

describe('crypto', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const a = encryptSecret('JBSWY3DPEHPK3PXP');
    const b = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(a).not.toBe(b);
    expect(a.startsWith('v1.')).toBe(true);
    expect(decryptSecret(a)).toBe('JBSWY3DPEHPK3PXP');
  });
  it('detects tampering', () => {
    const parts = encryptSecret('secret').split('.');
    parts[3] = Buffer.from('xxxxxx').toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
  });
  it('hashes and makes random tokens', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
```

`packages/modules/platform/src/audit.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { listAudit, recordAudit, verifyAuditChain } from './audit';
import { makeStaff } from './testing/fixtures';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('audit service', () => {
  it('records bigint values as strings and lists newest first with actor name', async () => {
    const s = await makeStaff(t.db, { roles: ['MD'], name: 'Ravi MD' });
    await recordAudit(t.db, { actorStaffId: s.id, action: 'test.first', entityType: 'thing', entityId: '1', after: { amount: 12345n } });
    await recordAudit(t.db, { actorStaffId: s.id, action: 'test.second', entityType: 'thing', entityId: '1', before: { a: 1 }, after: { a: 2 }, reason: 'fix' });
    const rows = await listAudit(t.db, { entityType: 'thing', entityId: '1' });
    expect(rows.map((r) => r.action)).toEqual(['test.second', 'test.first']);
    expect(rows[1]!.after).toEqual({ amount: '12345' });
    expect(rows[0]!.actorName).toBe('Ravi MD');
    expect(await verifyAuditChain(t.db)).toBeNull();
  });
  it('filters by action prefix and pages with beforeSeq', async () => {
    const all = await listAudit(t.db, { actionPrefix: 'test.' });
    const older = await listAudit(t.db, { actionPrefix: 'test.', beforeSeq: all[0]!.seq });
    expect(older.map((r) => r.action)).toEqual(['test.first']);
  });
});
```

`packages/modules/platform/src/auth/login.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { auditLog, eq, sessions, staff } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import { AUTH, getSessionContext, loginWithPin, revokeSession, sha256Hex } from '../index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('loginWithPin', () => {
  it('signs in with the right PIN and creates a hashed session', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const r = await loginWithPin(t.db, { mobile: `+91 ${s.mobile}`, pin: s.pin });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.mfaRequired).toBe(false);
    expect(r.mustChangePin).toBe(false);
    const [row] = await t.db.select().from(sessions).where(eq(sessions.id, sha256Hex(r.token)));
    expect(row).toBeDefined();
    const ctx = await getSessionContext(t.db, r.token);
    expect(ctx?.staff.id).toBe(s.id);
    expect(ctx?.roles).toEqual(['COLLECTION']);
  });

  it('flags 2FA for an MD and a starter PIN', async () => {
    const s = await makeStaff(t.db, { roles: ['MD'], starter: true });
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin });
    expect(r).toMatchObject({ ok: true, mfaRequired: true, mfaEnrolled: false, mustChangePin: true });
  });

  it('rejects unknown, inactive and malformed logins with the same answer', async () => {
    const inactive = await makeStaff(t.db, { roles: ['COLLECTION'], active: false });
    expect(await loginWithPin(t.db, { mobile: '9999999999', pin: '482915' })).toEqual({ ok: false, reason: 'INVALID' });
    expect(await loginWithPin(t.db, { mobile: inactive.mobile, pin: inactive.pin })).toEqual({ ok: false, reason: 'INVALID' });
    expect(await loginWithPin(t.db, { mobile: inactive.mobile, pin: 'abc' })).toEqual({ ok: false, reason: 'INVALID' });
  });

  it('locks after 5 wrong PINs for 15 minutes, then unlocks', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    for (let i = 0; i < AUTH.maxFailures - 1; i++) {
      expect(await loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, now)).toEqual({ ok: false, reason: 'INVALID' });
    }
    const locked = await loginWithPin(t.db, { mobile: s.mobile, pin: '000001' }, now);
    expect(locked).toMatchObject({ ok: false, reason: 'LOCKED' });
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now)).ok).toBe(false);
    const later = new Date(now.getTime() + (AUTH.lockMinutes + 1) * 60_000);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, later)).ok).toBe(true);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.failedPinAttempts).toBe(0);
  });

  it('never writes the PIN into the audit log', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'], pin: '739164' });
    await loginWithPin(t.db, { mobile: s.mobile, pin: '739164' });
    await loginWithPin(t.db, { mobile: s.mobile, pin: '111112' });
    const rows = await t.db.select().from(auditLog);
    expect(JSON.stringify(rows)).not.toContain('739164');
    expect(JSON.stringify(rows)).not.toContain('111112');
  });
});

describe('sessions', () => {
  it('expires after the idle limit and when revoked', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const now = new Date('2026-11-27T05:00:00Z');
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin }, now);
    if (!r.ok) throw new Error('login failed');
    expect(await getSessionContext(t.db, r.token, new Date(now.getTime() + 60 * 60_000))).not.toBeNull();
    const idle = new Date(now.getTime() + 60 * 60_000 + (AUTH.sessionIdleMinutes + 1) * 60_000);
    expect(await getSessionContext(t.db, r.token, idle)).toBeNull();

    const r2 = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin });
    if (!r2.ok) throw new Error('login failed');
    await revokeSession(t.db, r2.token);
    expect(await getSessionContext(t.db, r2.token)).toBeNull();
  });

  it('returns null for a deactivated staff member', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const r = await loginWithPin(t.db, { mobile: s.mobile, pin: s.pin });
    if (!r.ok) throw new Error('login failed');
    await t.db.update(staff).set({ active: false }).where(eq(staff.id, s.id));
    expect(await getSessionContext(t.db, r.token)).toBeNull();
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `pnpm vitest run --project platform`
Expected: FAIL (modules missing).

- [ ] **Step 4: Implement crypto, audit and PIN**

`packages/modules/platform/src/crypto.ts`:
```ts
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

function key(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error('APP_ENCRYPTION_KEY is not set');
  const k = Buffer.from(raw, 'base64');
  if (k.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return k;
}

/** AES-256-GCM. Output: v1.<iv>.<tag>.<ciphertext> (base64url). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.');
}

export function decryptSecret(payload: string): string {
  const [v, iv, tag, data] = payload.split('.');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('Unknown secret format');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
```

`packages/modules/platform/src/audit.ts`:
```ts
import { and, auditLog, desc, eq, ilike, lt, sql, staff, type DbOrTx } from '@mmgc/db';

export interface AuditEntryInput {
  actorStaffId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  ip?: string | null;
}

/** JSON-safe copy: bigint -> string, undefined -> null. */
export function toAuditJson(value: unknown): unknown {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

export async function recordAudit(db: DbOrTx, e: AuditEntryInput): Promise<void> {
  await db.insert(auditLog).values({
    actorStaffId: e.actorStaffId,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    before: toAuditJson(e.before),
    after: toAuditJson(e.after),
    reason: e.reason ?? null,
    ip: e.ip ?? null,
  });
}

export interface AuditRow {
  seq: bigint;
  at: Date;
  actorStaffId: string | null;
  actorName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  ip: string | null;
}

export interface AuditFilter {
  entityType?: string;
  entityId?: string;
  actorStaffId?: string;
  actionPrefix?: string;
  beforeSeq?: bigint;
  limit?: number;
}

export async function listAudit(db: DbOrTx, f: AuditFilter = {}): Promise<AuditRow[]> {
  const conds = [];
  if (f.entityType) conds.push(eq(auditLog.entityType, f.entityType));
  if (f.entityId) conds.push(eq(auditLog.entityId, f.entityId));
  if (f.actorStaffId) conds.push(eq(auditLog.actorStaffId, f.actorStaffId));
  if (f.actionPrefix) conds.push(ilike(auditLog.action, `${f.actionPrefix.replace(/[%_]/g, '')}%`));
  if (f.beforeSeq !== undefined) conds.push(lt(auditLog.seq, f.beforeSeq));
  return db
    .select({
      seq: auditLog.seq,
      at: auditLog.at,
      actorStaffId: auditLog.actorStaffId,
      actorName: staff.name,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      before: auditLog.before,
      after: auditLog.after,
      reason: auditLog.reason,
      ip: auditLog.ip,
    })
    .from(auditLog)
    .leftJoin(staff, eq(staff.id, auditLog.actorStaffId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditLog.seq))
    .limit(Math.min(Math.max(f.limit ?? 50, 1), 200));
}

/** Returns the seq of the first tampered row, or null if the chain is intact. */
export async function verifyAuditChain(db: DbOrTx): Promise<bigint | null> {
  const r = await db.execute(sql`SELECT audit_verify()::text AS broken`);
  const broken = (r.rows[0] as { broken: string | null } | undefined)?.broken ?? null;
  return broken === null ? null : BigInt(broken);
}
```

`packages/modules/platform/src/auth/pin.ts`:
```ts
import { randomInt } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

/** Returns an error message, or null when the new PIN is acceptable. */
export function validateNewPin(pin: string): string | null {
  if (!/^\d{6}$/.test(pin)) return 'PIN must be exactly 6 digits';
  if (/^(\d)\1{5}$/.test(pin)) return 'PIN cannot be the same digit six times';
  if ('0123456789'.includes(pin) || '9876543210'.includes(pin)) return 'PIN cannot be a sequence like 123456';
  return null;
}

export function hashPin(pin: string): Promise<string> {
  return hash(pin, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function verifyPin(pinHash: string, pin: string): Promise<boolean> {
  try {
    return await verify(pinHash, pin);
  } catch {
    return false;
  }
}

/** A random 6-digit starter PIN that passes validateNewPin. */
export function generateStarterPin(): string {
  for (;;) {
    const pin = randomInt(0, 1_000_000).toString().padStart(6, '0');
    if (validateNewPin(pin) === null) return pin;
  }
}
```

- [ ] **Step 5: Implement sessions and login**

`packages/modules/platform/src/auth/sessions.ts`:
```ts
import { and, eq, gt, isNull, ne, sessions, staff, staffRoles, type Db, type DbOrTx } from '@mmgc/db';
import type { Department, Role } from '@mmgc/domain';
import { randomToken, sha256Hex } from '../crypto';
import { requiresMfa, type Actor } from '../permissions';

export const AUTH = {
  maxFailures: 5,
  lockMinutes: 15,
  sessionAbsoluteHours: 12,
  sessionIdleMinutes: 120,
} as const;

export interface SessionStaff {
  id: string;
  name: string;
  mobile: string;
  branchId: string;
  department: Department;
  isDepartmentHead: boolean;
  pinIsStarter: boolean;
  totpEnabled: boolean;
}

export interface SessionContext {
  sessionId: string;
  staff: SessionStaff;
  roles: Role[];
  mfaVerified: boolean;
  mfaRequired: boolean;
}

export async function rolesOf(db: DbOrTx, staffId: string): Promise<Role[]> {
  const rows = await db.select({ role: staffRoles.role }).from(staffRoles).where(eq(staffRoles.staffId, staffId));
  return rows.map((r) => r.role).sort();
}

export async function createSession(
  db: DbOrTx,
  staffId: string,
  opts: { mfaVerified: boolean; ip?: string | null; userAgent?: string | null },
  now = new Date(),
): Promise<string> {
  const token = randomToken();
  await db.insert(sessions).values({
    id: sha256Hex(token),
    staffId,
    mfaVerified: opts.mfaVerified,
    ip: opts.ip ?? null,
    userAgent: opts.userAgent?.slice(0, 300) ?? null,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + AUTH.sessionAbsoluteHours * 3_600_000),
  });
  return token;
}

export async function getSessionContext(db: Db, token: string, now = new Date()): Promise<SessionContext | null> {
  const id = sha256Hex(token);
  const [r] = await db
    .select({ s: sessions, st: staff })
    .from(sessions)
    .innerJoin(staff, eq(staff.id, sessions.staffId))
    .where(and(eq(sessions.id, id), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .limit(1);
  if (!r || !r.st.active) return null;
  const idleMs = now.getTime() - r.s.lastSeenAt.getTime();
  if (idleMs > AUTH.sessionIdleMinutes * 60_000) {
    await db.update(sessions).set({ revokedAt: now }).where(eq(sessions.id, id));
    return null;
  }
  if (idleMs > 60_000) await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, id));
  const roles = await rolesOf(db, r.st.id);
  return {
    sessionId: id,
    staff: {
      id: r.st.id,
      name: r.st.name,
      mobile: r.st.mobile,
      branchId: r.st.branchId,
      department: r.st.department,
      isDepartmentHead: r.st.isDepartmentHead,
      pinIsStarter: r.st.pinIsStarter,
      totpEnabled: r.st.totpEnabledAt !== null,
    },
    roles,
    mfaVerified: r.s.mfaVerified,
    mfaRequired: requiresMfa(roles),
  };
}

export function actorFromSession(ctx: SessionContext): Actor {
  return { staffId: ctx.staff.id, roles: ctx.roles, branchId: ctx.staff.branchId };
}

export async function markSessionMfaVerified(db: DbOrTx, sessionId: string): Promise<void> {
  await db.update(sessions).set({ mfaVerified: true }).where(eq(sessions.id, sessionId));
}

export async function revokeSession(db: DbOrTx, token: string): Promise<void> {
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sha256Hex(token)));
}

export async function revokeAllSessions(db: DbOrTx, staffId: string, exceptSessionId?: string): Promise<void> {
  const conds = [eq(sessions.staffId, staffId), isNull(sessions.revokedAt)];
  if (exceptSessionId) conds.push(ne(sessions.id, exceptSessionId));
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(...conds));
}
```

`packages/modules/platform/src/auth/login.ts`:
```ts
import { eq, sql, staff, type Db } from '@mmgc/db';
import { normalizeMobile } from '@mmgc/domain';
import { recordAudit } from '../audit';
import { requiresMfa } from '../permissions';
import { hashPin, verifyPin } from './pin';
import { AUTH, createSession, rolesOf } from './sessions';

export interface LoginInput {
  mobile: string;
  pin: string;
  ip?: string | null;
  userAgent?: string | null;
}

export type LoginFailure = { ok: false; reason: 'INVALID' } | { ok: false; reason: 'LOCKED'; lockedUntil: Date };
export type LoginResult =
  | { ok: true; token: string; staffId: string; mfaRequired: boolean; mfaEnrolled: boolean; mustChangePin: boolean }
  | LoginFailure;

let dummyHash: Promise<string> | undefined;
const dummy = () => (dummyHash ??= hashPin('000000'));

export async function loginWithPin(db: Db, input: LoginInput, now = new Date()): Promise<LoginResult> {
  const mobile = normalizeMobile(input.mobile);
  const [row] = mobile ? await db.select().from(staff).where(eq(staff.mobile, mobile)).limit(1) : [];
  if (!row || !row.active || !/^\d{4,6}$/.test(input.pin)) {
    await verifyPin(await dummy(), input.pin); // same timing as a real check
    await recordAudit(db, {
      actorStaffId: null, action: 'auth.login_failed', entityType: 'staff', entityId: row?.id ?? null, ip: input.ip,
    });
    return { ok: false, reason: 'INVALID' };
  }
  if (row.lockedUntil && row.lockedUntil > now) return { ok: false, reason: 'LOCKED', lockedUntil: row.lockedUntil };
  if (!(await verifyPin(row.pinHash, input.pin))) return registerFailure(db, row.id, now, input.ip ?? null);

  await db.update(staff).set({ failedPinAttempts: 0, lockedUntil: null }).where(eq(staff.id, row.id));
  const roles = await rolesOf(db, row.id);
  const token = await createSession(db, row.id, { mfaVerified: false, ip: input.ip, userAgent: input.userAgent }, now);
  await recordAudit(db, { actorStaffId: row.id, action: 'auth.login', entityType: 'staff', entityId: row.id, ip: input.ip });
  return {
    ok: true,
    token,
    staffId: row.id,
    mfaRequired: requiresMfa(roles),
    mfaEnrolled: row.totpEnabledAt !== null,
    mustChangePin: row.pinIsStarter,
  };
}

/** Counts a wrong PIN or 2FA code. Locks the account after AUTH.maxFailures. */
export async function registerFailure(db: Db, staffId: string, now: Date, ip: string | null): Promise<LoginFailure> {
  const [u] = await db
    .update(staff)
    .set({ failedPinAttempts: sql`${staff.failedPinAttempts} + 1` })
    .where(eq(staff.id, staffId))
    .returning({ attempts: staff.failedPinAttempts });
  if ((u?.attempts ?? 0) >= AUTH.maxFailures) {
    const lockedUntil = new Date(now.getTime() + AUTH.lockMinutes * 60_000);
    await db.update(staff).set({ failedPinAttempts: 0, lockedUntil }).where(eq(staff.id, staffId));
    await recordAudit(db, { actorStaffId: staffId, action: 'auth.locked', entityType: 'staff', entityId: staffId, ip });
    return { ok: false, reason: 'LOCKED', lockedUntil };
  }
  await recordAudit(db, { actorStaffId: staffId, action: 'auth.login_failed', entityType: 'staff', entityId: staffId, ip });
  return { ok: false, reason: 'INVALID' };
}
```

`packages/modules/platform/src/auth/index.ts`:
```ts
export * from './pin';
export * from './sessions';
export * from './login';
```

`packages/modules/platform/src/index.ts`:
```ts
export * from './errors';
export * from './permissions';
export * from './crypto';
export * from './audit';
export * from './auth';
```

- [ ] **Step 6: Test fixtures**

`packages/modules/platform/src/testing/fixtures.ts`:
```ts
import { branches, concerns, eq, staff, staffRoles, type Db } from '@mmgc/db';
import type { Role } from '@mmgc/domain';
import { hashPin } from '../auth/pin';
import { encryptSecret } from '../crypto';
import type { Actor } from '../permissions';

export async function seedBranch(db: Db, code = 'HO') {
  const [created] = await db.insert(branches).values({ code, name: `${code} branch` }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(branches).where(eq(branches.code, code));
  return existing!;
}

export async function seedConcern(db: Db, code = 'GRC') {
  const [created] = await db.insert(concerns).values({ code, name: `${code} concern` }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(concerns).where(eq(concerns.code, code));
  return existing!;
}

export interface TestStaff {
  id: string;
  mobile: string;
  pin: string;
  actor: Actor;
}

const randomMobile = () => `9${Math.floor(100_000_000 + Math.random() * 899_999_999)}`;

/** Creates a staff member for tests. Default PIN 482915 (test value only). */
export async function makeStaff(
  db: Db,
  opts: { roles: Role[]; pin?: string; starter?: boolean; totpSecret?: string; name?: string; active?: boolean },
): Promise<TestStaff> {
  const branch = await seedBranch(db);
  const pin = opts.pin ?? '482915';
  const mobile = randomMobile();
  const [s] = await db
    .insert(staff)
    .values({
      name: opts.name ?? `Staff ${mobile.slice(-4)}`,
      mobile,
      pinHash: await hashPin(pin),
      pinIsStarter: opts.starter ?? false,
      branchId: branch.id,
      department: 'OPERATIONS',
      active: opts.active ?? true,
      totpSecretEnc: opts.totpSecret ? encryptSecret(opts.totpSecret) : null,
      totpEnabledAt: opts.totpSecret ? new Date() : null,
    })
    .returning();
  await db.insert(staffRoles).values(opts.roles.map((role) => ({ staffId: s!.id, role })));
  return { id: s!.id, mobile, pin, actor: { staffId: s!.id, roles: opts.roles, branchId: branch.id } };
}
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `pnpm vitest run --project platform`
Expected: PASS (crypto, audit, login, sessions, plus the Task 6 tests).

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "feat(platform): audit service, PIN login with lockout, hashed sessions

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: TOTP 2FA and PIN change

**Files:**
- Create:
  - `packages/modules/platform/src/auth/totp.ts`
  - `packages/modules/platform/src/auth/mfa.ts`
- Modify: `packages/modules/platform/src/auth/index.ts`
- Test: `packages/modules/platform/src/auth/mfa.test.ts`

**Interfaces:**
- Consumes: `registerFailure`, `markSessionMfaVerified`, `revokeAllSessions`, `encryptSecret`, `decryptSecret`, `recordAudit`, `validateNewPin`, `hashPin`, `verifyPin`.
- Produces:
  - **TOTP helpers:**
    - `newTotpSecret(): string`
    - `totpUri(secret, label): string`
    - `matchTotpStep(secret, code, nowMs?): number | null`
  - **Enrollment and verification:**
    - `beginTotpEnrollment(db, staffId): Promise<{ secret: string; uri: string }>`
    - `confirmTotpEnrollment(db, { staffId, sessionId, code, now? }): Promise<void>`. It throws `ValidationError` on a bad code.
    - `verifySessionMfa(db, { staffId, sessionId, code, ip?, now? }): Promise<'OK' | 'INVALID' | 'LOCKED'>`
  - **PIN change:** `changePin(db, { staffId, sessionId, oldPin, newPin }): Promise<void>`. It throws `ValidationError`.

- [ ] **Step 1: Write the failing tests**

`packages/modules/platform/src/auth/mfa.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { eq, sessions, staff } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import {
  AUTH, ValidationError, beginTotpEnrollment, changePin, confirmTotpEnrollment, getSessionContext, loginWithPin,
  verifySessionMfa,
} from '../index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

const codeAt = (secret: string, ms: number) => authenticator.clone({ epoch: ms }).generate(secret);

async function signIn(mobile: string, pin: string) {
  const r = await loginWithPin(t.db, { mobile, pin });
  if (!r.ok) throw new Error('login failed');
  const ctx = (await getSessionContext(t.db, r.token))!;
  return { token: r.token, sessionId: ctx.sessionId };
}

describe('TOTP enrollment', () => {
  it('enrolls with a correct code and marks the session verified', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    const { token, sessionId } = await signIn(md.mobile, md.pin);
    const { secret, uri } = await beginTotpEnrollment(t.db, md.id);
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain('MMGC-360');
    const now = Date.now();
    await confirmTotpEnrollment(t.db, { staffId: md.id, sessionId, code: codeAt(secret, now), now: new Date(now) });
    const ctx = await getSessionContext(t.db, token);
    expect(ctx?.mfaVerified).toBe(true);
    expect(ctx?.staff.totpEnabled).toBe(true);
    const [row] = await t.db.select().from(staff).where(eq(staff.id, md.id));
    expect(row!.totpSecretEnc).not.toContain(secret);
  });

  it('rejects a wrong code during enrollment', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    const { sessionId } = await signIn(md.mobile, md.pin);
    await beginTotpEnrollment(t.db, md.id);
    await expect(confirmTotpEnrollment(t.db, { staffId: md.id, sessionId, code: '000000' })).rejects.toThrow(ValidationError);
  });
});

describe('verifySessionMfa', () => {
  const secret = 'JBSWY3DPEHPK3PXP';

  it('accepts a valid code once and rejects a replay', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { sessionId } = await signIn(md.mobile, md.pin);
    const now = Date.now();
    const code = codeAt(secret, now);
    expect(await verifySessionMfa(t.db, { staffId: md.id, sessionId, code, now: new Date(now) })).toBe('OK');
    const [s] = await t.db.select().from(sessions).where(eq(sessions.id, sessionId));
    expect(s!.mfaVerified).toBe(true);
    const second = await signIn(md.mobile, md.pin);
    expect(await verifySessionMfa(t.db, { staffId: md.id, sessionId: second.sessionId, code, now: new Date(now) })).toBe('INVALID');
  });

  it('locks after repeated wrong codes', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'], totpSecret: secret });
    const { sessionId } = await signIn(md.mobile, md.pin);
    let last = '';
    for (let i = 0; i < AUTH.maxFailures; i++) last = await verifySessionMfa(t.db, { staffId: md.id, sessionId, code: '000000' });
    expect(last).toBe('LOCKED');
  });
});

describe('changePin', () => {
  it('changes a starter PIN and signs out other sessions', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'], starter: true });
    const a = await signIn(s.mobile, s.pin);
    const b = await signIn(s.mobile, s.pin);
    await changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: '583926' });
    expect(await getSessionContext(t.db, a.token)).not.toBeNull();
    expect(await getSessionContext(t.db, b.token)).toBeNull();
    const [row] = await t.db.select().from(staff).where(eq(staff.id, s.id));
    expect(row!.pinIsStarter).toBe(false);
    expect((await loginWithPin(t.db, { mobile: s.mobile, pin: '583926' })).ok).toBe(true);
  });

  it('rejects a wrong current PIN, a weak PIN and the same PIN', async () => {
    const s = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const a = await signIn(s.mobile, s.pin);
    await expect(changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: '111112', newPin: '583926' })).rejects.toThrow(/current PIN/);
    await expect(changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: '123456' })).rejects.toThrow(/sequence/);
    await expect(changePin(t.db, { staffId: s.id, sessionId: a.sessionId, oldPin: s.pin, newPin: s.pin })).rejects.toThrow(/different/);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run --project platform`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement**

`packages/modules/platform/src/auth/totp.ts`:
```ts
import { authenticator } from 'otplib';

const ISSUER = 'MMGC-360';

export const newTotpSecret = () => authenticator.generateSecret();

export const totpUri = (secret: string, label: string) => authenticator.keyuri(label, ISSUER, secret);

/** Returns the 30-second time step the code belongs to (±1 step), or null. */
export function matchTotpStep(secret: string, code: string, nowMs: number = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const delta = authenticator.clone({ epoch: nowMs, window: 1 }).checkDelta(code, secret);
  if (delta === null) return null;
  return Math.floor(nowMs / 30_000) + delta;
}
```

`packages/modules/platform/src/auth/mfa.ts`:
```ts
import { eq, staff, type Db } from '@mmgc/db';
import { recordAudit } from '../audit';
import { decryptSecret, encryptSecret } from '../crypto';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { registerFailure } from './login';
import { hashPin, validateNewPin, verifyPin } from './pin';
import { markSessionMfaVerified, revokeAllSessions } from './sessions';
import { matchTotpStep, newTotpSecret, totpUri } from './totp';

async function loadStaff(db: Db, staffId: string) {
  const [row] = await db.select().from(staff).where(eq(staff.id, staffId)).limit(1);
  if (!row || !row.active) throw new NotFoundError();
  return row;
}

export async function beginTotpEnrollment(db: Db, staffId: string): Promise<{ secret: string; uri: string }> {
  const row = await loadStaff(db, staffId);
  if (row.totpEnabledAt) throw new ConflictError('2-step verification is already set up for this account.');
  const secret = newTotpSecret();
  await db.update(staff).set({ totpSecretEnc: encryptSecret(secret) }).where(eq(staff.id, staffId));
  return { secret, uri: totpUri(secret, `${row.name} (${row.mobile})`) };
}

export async function confirmTotpEnrollment(
  db: Db,
  input: { staffId: string; sessionId: string; code: string; now?: Date },
): Promise<void> {
  const row = await loadStaff(db, input.staffId);
  if (!row.totpSecretEnc) throw new ValidationError('Start the 2-step verification setup first.');
  const now = input.now ?? new Date();
  const step = matchTotpStep(decryptSecret(row.totpSecretEnc), input.code.trim(), now.getTime());
  if (step === null) {
    throw new ValidationError('That code is not right. Check the time on your phone and try the newest code.', {
      code: 'That code is not right',
    });
  }
  await db.update(staff).set({ totpEnabledAt: now, totpLastStep: step }).where(eq(staff.id, input.staffId));
  await markSessionMfaVerified(db, input.sessionId);
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.totp_enabled', entityType: 'staff', entityId: input.staffId });
}

export async function verifySessionMfa(
  db: Db,
  input: { staffId: string; sessionId: string; code: string; ip?: string | null; now?: Date },
): Promise<'OK' | 'INVALID' | 'LOCKED'> {
  const now = input.now ?? new Date();
  const row = await loadStaff(db, input.staffId);
  if (row.lockedUntil && row.lockedUntil > now) return 'LOCKED';
  if (!row.totpSecretEnc || !row.totpEnabledAt) return 'INVALID';
  const step = matchTotpStep(decryptSecret(row.totpSecretEnc), input.code.trim(), now.getTime());
  const replay = step !== null && row.totpLastStep !== null && step <= row.totpLastStep;
  if (step === null || replay) {
    const r = await registerFailure(db, input.staffId, now, input.ip ?? null);
    return r.reason === 'LOCKED' ? 'LOCKED' : 'INVALID';
  }
  await db.update(staff).set({ totpLastStep: step, failedPinAttempts: 0 }).where(eq(staff.id, input.staffId));
  await markSessionMfaVerified(db, input.sessionId);
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.mfa_verified', entityType: 'staff', entityId: input.staffId, ip: input.ip });
  return 'OK';
}

export async function changePin(
  db: Db,
  input: { staffId: string; sessionId: string; oldPin: string; newPin: string },
): Promise<void> {
  const row = await loadStaff(db, input.staffId);
  if (!(await verifyPin(row.pinHash, input.oldPin))) {
    throw new ValidationError('Your current PIN is not right.', { oldPin: 'Your current PIN is not right' });
  }
  const problem = validateNewPin(input.newPin);
  if (problem) throw new ValidationError(problem, { newPin: problem });
  if (input.newPin === input.oldPin) {
    throw new ValidationError('Choose a PIN different from the current one.', { newPin: 'Choose a different PIN' });
  }
  await db
    .update(staff)
    .set({ pinHash: await hashPin(input.newPin), pinIsStarter: false, updatedAt: new Date() })
    .where(eq(staff.id, input.staffId));
  await revokeAllSessions(db, input.staffId, input.sessionId);
  await recordAudit(db, { actorStaffId: input.staffId, action: 'auth.pin_changed', entityType: 'staff', entityId: input.staffId });
}
```

Append to `packages/modules/platform/src/auth/index.ts`:
```ts
export * from './totp';
export * from './mfa';
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run --project platform`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(platform): TOTP 2-step verification with replay protection, PIN change

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Staff and organisation administration

**Files:**
- Create:
  - `packages/modules/platform/src/staff.ts`
  - `packages/modules/platform/src/org.ts`
- Modify: `packages/modules/platform/src/index.ts`
- Test:
  - `packages/modules/platform/src/staff.test.ts`
  - `packages/modules/platform/src/org.test.ts`

**Interfaces:**
- Consumes: `assertCan`, `canAssignRoles`, `PRIVILEGED_ROLES`, `parseInput`, errors, `recordAudit`, `generateStarterPin`, `hashPin`, `revokeAllSessions`, `rolesOf`; `normalizeMobile`, `ROLES`, `DEPARTMENTS` from `@mmgc/domain`.
- Produces:
  - **Types:** `interface StaffRow { id; name; mobile; branchId; branchName; department; isDepartmentHead; active; pinIsStarter; totpEnabled; locked: boolean; roles: Role[]; createdAt }`
  - **Staff:**
    - `listStaff(db, { q?, includeInactive? }?): Promise<StaffRow[]>`
    - `getStaff(db, id): Promise<StaffRow>`
    - `createStaff(db, actor, input): Promise<{ staffId: string; starterPin: string }>`
    - `updateStaff(db, actor, staffId, input: { name; branchId; department; isDepartmentHead })`
    - `setStaffRoles(db, actor, staffId, roles: Role[])`
    - `setStaffActive(db, actor, staffId, active: boolean)`
    - `resetStaffPin(db, actor, staffId): Promise<{ starterPin: string }>`
    - `resetStaffTotp(db, actor, staffId)`
  - **Branches:**
    - `listBranches(db, { activeOnly? }?)`
    - `createBranch(db, actor, { code, name, address? })`
    - `updateBranch(db, actor, id, { name, address, active })`
  - **Concerns:**
    - `listConcerns(db, { activeOnly? }?)`
    - `createConcern(db, actor, { code, name })`
    - `updateConcern(db, actor, id, { name, active })`

- [ ] **Step 1: Write the failing tests**

`packages/modules/platform/src/staff.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff, seedBranch } from './testing/fixtures';
import {
  ConflictError, ForbiddenError, ValidationError, createStaff, getStaff, listAudit, listStaff, loginWithPin,
  resetStaffPin, setStaffActive, setStaffRoles, updateStaff,
} from './index';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
let it_: Awaited<ReturnType<typeof makeStaff>>;
let branchId: string;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'First MD' });
  it_ = await makeStaff(t.db, { roles: ['IT_ADMIN'], name: 'IT Person' });
  branchId = (await seedBranch(t.db)).id;
});
afterAll(async () => { await t.drop(); });

const input = (over: Record<string, unknown> = {}) => ({
  name: 'Dheepak', mobile: '98431 00001', branchId, department: 'COLLECTION', isDepartmentHead: false,
  roles: ['COLLECTION'], ...over,
});

describe('createStaff', () => {
  it('creates staff with a starter PIN that works once', async () => {
    const { staffId, starterPin } = await createStaff(t.db, it_.actor, input());
    expect(starterPin).toMatch(/^\d{6}$/);
    const row = await getStaff(t.db, staffId);
    expect(row).toMatchObject({ name: 'Dheepak', mobile: '9843100001', roles: ['COLLECTION'], pinIsStarter: true });
    const login = await loginWithPin(t.db, { mobile: '9843100001', pin: starterPin });
    expect(login).toMatchObject({ ok: true, mustChangePin: true });
    const audit = await listAudit(t.db, { entityType: 'staff', entityId: staffId });
    expect(audit[0]!.action).toBe('staff.created');
    expect(JSON.stringify(audit)).not.toContain(starterPin);
  });
  it('validates input with field messages', async () => {
    await expect(createStaff(t.db, it_.actor, input({ mobile: '123', roles: [] }))).rejects.toSatisfy(
      (e: unknown) => e instanceof ValidationError && 'mobile' in e.fieldErrors && 'roles' in e.fieldErrors,
    );
  });
  it('rejects a duplicate mobile', async () => {
    await expect(createStaff(t.db, it_.actor, input())).rejects.toThrow(ConflictError);
  });
  it('only an MD can create an MD', async () => {
    await expect(createStaff(t.db, it_.actor, input({ mobile: '9843100002', roles: ['MD'] }))).rejects.toThrow(ForbiddenError);
    await expect(createStaff(t.db, md.actor, input({ mobile: '9843100002', roles: ['MD'] }))).resolves.toBeDefined();
  });
  it('a collector cannot manage staff', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(createStaff(t.db, c.actor, input({ mobile: '9843100003' }))).rejects.toThrow(ForbiddenError);
  });
});

describe('roles, activation and resets', () => {
  it('cannot change your own roles or deactivate yourself', async () => {
    await expect(setStaffRoles(t.db, it_.actor, it_.id, ['COLLECTION'])).rejects.toThrow(ForbiddenError);
    await expect(setStaffActive(t.db, it_.actor, it_.id, false)).rejects.toThrow(ForbiddenError);
  });
  it('keeps at least one active MD', async () => {
    const md2 = await makeStaff(t.db, { roles: ['MD'] });
    const all = (await listStaff(t.db)).filter((s) => s.roles.includes('MD') && s.active);
    for (const m of all) if (m.id !== md2.id && m.id !== md.id) await setStaffActive(t.db, md.actor, m.id, false);
    await setStaffActive(t.db, md2.actor, md.id, false);
    await expect(setStaffActive(t.db, md.actor, md2.id, false)).rejects.toThrow(/at least one active MD/);
  });
  it('resetStaffPin gives a new starter PIN and unlocks', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    const { starterPin } = await resetStaffPin(t.db, it_.actor, c.id);
    expect((await loginWithPin(t.db, { mobile: c.mobile, pin: c.pin })).ok).toBe(false);
    expect(await loginWithPin(t.db, { mobile: c.mobile, pin: starterPin })).toMatchObject({ ok: true, mustChangePin: true });
  });
  it('updateStaff changes details and is audited', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await updateStaff(t.db, it_.actor, c.id, { name: 'Anand K', branchId, department: 'COLLECTION', isDepartmentHead: true });
    expect(await getStaff(t.db, c.id)).toMatchObject({ name: 'Anand K', isDepartmentHead: true });
    expect((await listAudit(t.db, { entityId: c.id }))[0]!.action).toBe('staff.updated');
  });
  it('listStaff searches by name or mobile digits', async () => {
    expect((await listStaff(t.db, { q: 'dheep' })).map((s) => s.name)).toContain('Dheepak');
    expect((await listStaff(t.db, { q: '3100001' })).map((s) => s.name)).toContain('Dheepak');
  });
});
```

`packages/modules/platform/src/org.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff } from './testing/fixtures';
import {
  ConflictError, ForbiddenError, createBranch, createConcern, listBranches, listConcerns, updateBranch, updateConcern,
} from './index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('branches and concerns', () => {
  it('creates, lists and updates branches with upper-case codes', async () => {
    const admin = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    const { id } = await createBranch(t.db, admin.actor, { code: 'cbe1', name: 'Coimbatore 1', address: 'RS Puram' });
    expect((await listBranches(t.db)).find((b) => b.id === id)?.code).toBe('CBE1');
    await updateBranch(t.db, admin.actor, id, { name: 'Coimbatore Main', address: 'RS Puram', active: false });
    expect((await listBranches(t.db, { activeOnly: true })).some((b) => b.id === id)).toBe(false);
    await expect(createBranch(t.db, admin.actor, { code: 'CBE1', name: 'Dup' })).rejects.toThrow(ConflictError);
  });
  it('creates the AP, GRC and MAX concerns', async () => {
    const md = await makeStaff(t.db, { roles: ['MD'] });
    for (const code of ['AP', 'MAX']) await createConcern(t.db, md.actor, { code, name: `${code} concern` });
    const list = await listConcerns(t.db);
    expect(list.map((c) => c.code)).toEqual(expect.arrayContaining(['AP', 'MAX']));
    await updateConcern(t.db, md.actor, list[0]!.id, { name: 'Renamed', active: true });
  });
  it('requires admin.org.manage', async () => {
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(createConcern(t.db, c.actor, { code: 'ZZ', name: 'x' })).rejects.toThrow(ForbiddenError);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run --project platform`
Expected: FAIL.

- [ ] **Step 3: Implement `staff.ts`**

`packages/modules/platform/src/staff.ts`:
```ts
import { z } from 'zod';
import {
  and, branches, eq, ilike, inArray, isUniqueViolation, ne, or, staff, staffRoles, type Db, type DbOrTx,
} from '@mmgc/db';
import { DEPARTMENTS, ROLES, normalizeMobile, type Department, type Role } from '@mmgc/domain';
import { recordAudit } from './audit';
import { generateStarterPin, hashPin } from './auth/pin';
import { revokeAllSessions, rolesOf } from './auth/sessions';
import { ConflictError, ForbiddenError, NotFoundError, parseInput } from './errors';
import { PRIVILEGED_ROLES, assertCan, canAssignRoles, type Actor } from './permissions';

export interface StaffRow {
  id: string;
  name: string;
  mobile: string;
  branchId: string;
  branchName: string;
  department: Department;
  isDepartmentHead: boolean;
  active: boolean;
  pinIsStarter: boolean;
  totpEnabled: boolean;
  locked: boolean;
  roles: Role[];
  createdAt: Date;
}

const mobileField = z.string().transform((v, ctx) => {
  const m = normalizeMobile(v);
  if (!m) {
    ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit Indian mobile number' });
    return z.NEVER;
  }
  return m;
});

const detailsSchema = z.object({
  name: z.string().trim().min(2, 'Enter the full name').max(80),
  branchId: z.uuid('Pick a branch'),
  department: z.enum(DEPARTMENTS, 'Pick a department'),
  isDepartmentHead: z.boolean(),
});
const createSchema = detailsSchema.extend({
  mobile: mobileField,
  roles: z.array(z.enum(ROLES)).min(1, 'Pick at least one role'),
});
const rolesSchema = z.array(z.enum(ROLES)).min(1, 'Pick at least one role');

async function hydrate(db: DbOrTx, rows: { st: typeof staff.$inferSelect; branchName: string }[]): Promise<StaffRow[]> {
  const ids = rows.map((r) => r.st.id);
  const roleRows = ids.length
    ? await db.select().from(staffRoles).where(inArray(staffRoles.staffId, ids))
    : [];
  const now = new Date();
  return rows.map(({ st, branchName }) => ({
    id: st.id,
    name: st.name,
    mobile: st.mobile,
    branchId: st.branchId,
    branchName,
    department: st.department,
    isDepartmentHead: st.isDepartmentHead,
    active: st.active,
    pinIsStarter: st.pinIsStarter,
    totpEnabled: st.totpEnabledAt !== null,
    locked: st.lockedUntil !== null && st.lockedUntil > now,
    roles: roleRows.filter((r) => r.staffId === st.id).map((r) => r.role).sort(),
    createdAt: st.createdAt,
  }));
}

export async function listStaff(db: DbOrTx, f: { q?: string; includeInactive?: boolean } = {}): Promise<StaffRow[]> {
  const conds = [];
  if (!f.includeInactive) conds.push(eq(staff.active, true));
  const q = f.q?.trim();
  if (q) {
    const digits = q.replace(/\D/g, '');
    conds.push(or(ilike(staff.name, `%${q.replace(/[%_]/g, '')}%`), ...(digits.length >= 3 ? [ilike(staff.mobile, `%${digits}%`)] : [])));
  }
  const rows = await db
    .select({ st: staff, branchName: branches.name })
    .from(staff)
    .innerJoin(branches, eq(branches.id, staff.branchId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(staff.name);
  return hydrate(db, rows);
}

export async function getStaff(db: DbOrTx, id: string): Promise<StaffRow> {
  const rows = await db
    .select({ st: staff, branchName: branches.name })
    .from(staff)
    .innerJoin(branches, eq(branches.id, staff.branchId))
    .where(eq(staff.id, id));
  const [row] = await hydrate(db, rows);
  if (!row) throw new NotFoundError('This staff member was not found.');
  return row;
}

/** IT/HR may manage ordinary staff; anyone holding a privileged role can only be changed by an MD. */
async function assertMayManage(db: DbOrTx, actor: Actor, targetId: string): Promise<Role[]> {
  assertCan(actor, 'admin.staff.manage');
  const roles = await rolesOf(db, targetId);
  if (!canAssignRoles(actor.roles, roles)) throw new ForbiddenError('Only an MD can change an MD, OH or IT Admin.');
  return roles;
}

async function assertAnotherActiveMd(db: DbOrTx, excludingId: string): Promise<void> {
  const rows = await db
    .select({ id: staff.id })
    .from(staff)
    .innerJoin(staffRoles, eq(staffRoles.staffId, staff.id))
    .where(and(eq(staffRoles.role, 'MD'), eq(staff.active, true), ne(staff.id, excludingId)))
    .limit(1);
  if (rows.length === 0) throw new ConflictError('MMGC must always have at least one active MD.');
}

export async function createStaff(db: Db, actor: Actor, input: unknown): Promise<{ staffId: string; starterPin: string }> {
  assertCan(actor, 'admin.staff.manage');
  const data = parseInput(createSchema, input);
  if (!canAssignRoles(actor.roles, data.roles)) throw new ForbiddenError('Only an MD can give the MD, OH or IT Admin role.');
  const starterPin = generateStarterPin();
  const pinHash = await hashPin(starterPin);
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.mobile, data.mobile)).limit(1);
      if (existing) throw new ConflictError('A staff member with this mobile number already exists.');
      const [row] = await tx
        .insert(staff)
        .values({
          name: data.name, mobile: data.mobile, pinHash, pinIsStarter: true, branchId: data.branchId,
          department: data.department, isDepartmentHead: data.isDepartmentHead,
        })
        .returning({ id: staff.id });
      await tx.insert(staffRoles).values(data.roles.map((role) => ({ staffId: row!.id, role })));
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'staff.created', entityType: 'staff', entityId: row!.id, after: data });
      return { staffId: row!.id, starterPin };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('A staff member with this mobile number already exists.');
    throw e;
  }
}

export async function updateStaff(db: Db, actor: Actor, staffId: string, input: unknown): Promise<void> {
  const data = parseInput(detailsSchema, input);
  await db.transaction(async (tx) => {
    await assertMayManage(tx, actor, staffId);
    const before = await getStaff(tx, staffId);
    await tx.update(staff).set({ ...data, updatedAt: new Date() }).where(eq(staff.id, staffId));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'staff.updated', entityType: 'staff', entityId: staffId,
      before: { name: before.name, branchId: before.branchId, department: before.department, isDepartmentHead: before.isDepartmentHead },
      after: data,
    });
  });
}

export async function setStaffRoles(db: Db, actor: Actor, staffId: string, roles: unknown): Promise<void> {
  const next = parseInput(rolesSchema, roles);
  if (actor.staffId === staffId) throw new ForbiddenError('You cannot change your own roles. Ask another admin.');
  await db.transaction(async (tx) => {
    const current = await assertMayManage(tx, actor, staffId);
    if (!canAssignRoles(actor.roles, next)) throw new ForbiddenError('Only an MD can give the MD, OH or IT Admin role.');
    if (current.includes('MD') && !next.includes('MD')) await assertAnotherActiveMd(tx, staffId);
    await tx.delete(staffRoles).where(eq(staffRoles.staffId, staffId));
    await tx.insert(staffRoles).values([...new Set(next)].map((role) => ({ staffId, role })));
    await revokeAllSessions(tx, staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'staff.roles_changed', entityType: 'staff', entityId: staffId, before: current, after: next });
  });
}

export async function setStaffActive(db: Db, actor: Actor, staffId: string, active: boolean): Promise<void> {
  if (actor.staffId === staffId) throw new ForbiddenError('You cannot deactivate your own account.');
  await db.transaction(async (tx) => {
    const roles = await assertMayManage(tx, actor, staffId);
    if (!active && roles.includes('MD')) await assertAnotherActiveMd(tx, staffId);
    await tx.update(staff).set({ active, updatedAt: new Date() }).where(eq(staff.id, staffId));
    if (!active) await revokeAllSessions(tx, staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: active ? 'staff.activated' : 'staff.deactivated', entityType: 'staff', entityId: staffId });
  });
}

export async function resetStaffPin(db: Db, actor: Actor, staffId: string): Promise<{ starterPin: string }> {
  if (actor.staffId === staffId) throw new ForbiddenError('Use "Change PIN" on your own account.');
  const starterPin = generateStarterPin();
  const pinHash = await hashPin(starterPin);
  await db.transaction(async (tx) => {
    await assertMayManage(tx, actor, staffId);
    await tx.update(staff).set({ pinHash, pinIsStarter: true, failedPinAttempts: 0, failedTotpAttempts: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(staff.id, staffId));
    await revokeAllSessions(tx, staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'staff.pin_reset', entityType: 'staff', entityId: staffId });
  });
  return { starterPin };
}

export async function resetStaffTotp(db: Db, actor: Actor, staffId: string): Promise<void> {
  if (actor.staffId === staffId) throw new ForbiddenError('Ask another admin to reset your 2-step verification.');
  await db.transaction(async (tx) => {
    await assertMayManage(tx, actor, staffId);
    await tx.update(staff).set({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null, failedTotpAttempts: 0, updatedAt: new Date() }).where(eq(staff.id, staffId));
    await revokeAllSessions(tx, staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'staff.totp_reset', entityType: 'staff', entityId: staffId });
  });
}

/** Exposed so screens can show which roles need an MD. */
export const isPrivilegedRole = (r: Role) => PRIVILEGED_ROLES.has(r);
```

- [ ] **Step 4: Implement `org.ts`**

`packages/modules/platform/src/org.ts`:
```ts
import { z } from 'zod';
import { branches, concerns, eq, isUniqueViolation, type Db, type DbOrTx } from '@mmgc/db';
import { recordAudit } from './audit';
import { ConflictError, NotFoundError, parseInput } from './errors';
import { assertCan, type Actor } from './permissions';

const branchCreate = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/, 'Use 2–10 letters or digits, like HO or CBE1'),
  name: z.string().trim().min(2, 'Enter the branch name').max(80),
  address: z.string().trim().max(300).default(''),
});
const branchUpdate = z.object({
  name: z.string().trim().min(2, 'Enter the branch name').max(80),
  address: z.string().trim().max(300),
  active: z.boolean(),
});
const concernCreate = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{2,6}$/, 'Use 2–6 letters, like GRC'),
  name: z.string().trim().min(2, 'Enter the concern name').max(80),
});
const concernUpdate = z.object({ name: z.string().trim().min(2).max(80), active: z.boolean() });

export async function listBranches(db: DbOrTx, f: { activeOnly?: boolean } = {}) {
  return db.select().from(branches).where(f.activeOnly ? eq(branches.active, true) : undefined).orderBy(branches.code);
}

export async function listConcerns(db: DbOrTx, f: { activeOnly?: boolean } = {}) {
  return db.select().from(concerns).where(f.activeOnly ? eq(concerns.active, true) : undefined).orderBy(concerns.code);
}

async function insertUnique<T>(fn: () => Promise<T>, message: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(message);
    throw e;
  }
}

export async function createBranch(db: Db, actor: Actor, input: unknown): Promise<{ id: string }> {
  assertCan(actor, 'admin.org.manage');
  const data = parseInput(branchCreate, input);
  return insertUnique(
    () => db.transaction(async (tx) => {
      const [row] = await tx.insert(branches).values(data).returning({ id: branches.id });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'branch.created', entityType: 'branch', entityId: row!.id, after: data });
      return { id: row!.id };
    }),
    `Branch code ${data.code} is already used.`,
  );
}

export async function updateBranch(db: Db, actor: Actor, id: string, input: unknown): Promise<void> {
  assertCan(actor, 'admin.org.manage');
  const data = parseInput(branchUpdate, input);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(branches).where(eq(branches.id, id));
    if (!before) throw new NotFoundError('This branch was not found.');
    await tx.update(branches).set(data).where(eq(branches.id, id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'branch.updated', entityType: 'branch', entityId: id, before, after: data });
  });
}

export async function createConcern(db: Db, actor: Actor, input: unknown): Promise<{ id: string }> {
  assertCan(actor, 'admin.org.manage');
  const data = parseInput(concernCreate, input);
  return insertUnique(
    () => db.transaction(async (tx) => {
      const [row] = await tx.insert(concerns).values(data).returning({ id: concerns.id });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'concern.created', entityType: 'concern', entityId: row!.id, after: data });
      return { id: row!.id };
    }),
    `Concern code ${data.code} is already used.`,
  );
}

export async function updateConcern(db: Db, actor: Actor, id: string, input: unknown): Promise<void> {
  assertCan(actor, 'admin.org.manage');
  const data = parseInput(concernUpdate, input);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(concerns).where(eq(concerns.id, id));
    if (!before) throw new NotFoundError('This concern was not found.');
    await tx.update(concerns).set(data).where(eq(concerns.id, id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'concern.updated', entityType: 'concern', entityId: id, before, after: data });
  });
}
```

Append to `packages/modules/platform/src/index.ts`:
```ts
export * from './staff';
export * from './org';
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run --project platform`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat(platform): staff administration with role guards; branches and concerns

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Versioned settings (admin-set business rules)

**Files:**
- Create:
  - `packages/db/src/schema/settings.ts`
  - generated `packages/db/drizzle/0004_settings.sql`
  - custom `packages/db/drizzle/0005_settings_guard.sql`
  - `packages/modules/platform/src/settings/registry.ts`
  - `packages/modules/platform/src/settings/service.ts`
  - `packages/modules/platform/src/settings/index.ts`
- Modify:
  - `packages/db/src/schema/index.ts`
  - `packages/modules/platform/src/index.ts`
- Test: `packages/modules/platform/src/settings/settings.test.ts`

**Interfaces:**
- Produces:
  - **Table:** `settings` { key, version, value (jsonb), createdBy, createdAt }, pk(key, version), append-only.
  - **Registry:**
    - `SETTINGS` registry with keys: `company`, `ltv.bands`, `approval.limits`, `cash.limits`, `gold.purities`, `loan.series`, `whatsapp.templates`, `sla.hours`
    - `type SettingKey`, `type SettingValue<K>`
    - `SETTING_KEYS: SettingKey[]`
    - `TEMPLATE_PLACEHOLDERS`
  - **Service:**
    - `getSetting<K>(db, key: K): Promise<SettingValue<K>>`
    - `listSettings(db): Promise<{ key; version; value; updatedAt; updatedBy }[]>`
    - `updateSetting<K>(db, actor, key: K, value: unknown, reason?: string): Promise<{ version: number }>`
    - `settingHistory(db, key): Promise<{ version; value; createdAt; createdByName }[]>`

- [ ] **Step 1: Schema and migrations**

`packages/db/src/schema/settings.ts`:
```ts
import { integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { staff } from './org';

/** Append-only: every change is a new version. The highest version is current. */
export const settings = pgTable(
  'settings',
  {
    key: text('key').notNull(),
    version: integer('version').notNull(),
    value: jsonb('value').notNull(),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.key, t.version] })],
);
```

Append to `packages/db/src/schema/index.ts`:
```ts
export * from './settings';
```

Run:
```bash
pnpm --filter @mmgc/db exec drizzle-kit generate --name=settings
pnpm --filter @mmgc/db exec drizzle-kit generate --custom --name=settings_guard
```

Fill `packages/db/drizzle/0005_settings_guard.sql`:
```sql
CREATE TRIGGER settings_no_change BEFORE UPDATE OR DELETE ON settings FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER settings_no_truncate BEFORE TRUNCATE ON settings FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
```

- [ ] **Step 2: Write the failing tests**

`packages/modules/platform/src/settings/settings.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { isRaisedException, settings, sql } from '@mmgc/db';
import { makeStaff } from '../testing/fixtures';
import {
  ConflictError, ForbiddenError, ValidationError, getSetting, listAudit, listSettings, settingHistory, updateSetting,
} from '../index';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'Senthil MD' });
});
afterAll(async () => { await t.drop(); });

describe('settings', () => {
  it('returns defaults before anything is saved', async () => {
    expect(await getSetting(t.db, 'ltv.bands')).toEqual({ safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 });
    expect((await getSetting(t.db, 'gold.purities')).map((p) => p.ppt)).toEqual([999, 916, 750]);
  });

  it('saves a new version, audits before/after and keeps history', async () => {
    const r = await updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 8500, watchBelowBps: 9000, highBelowBps: 9500 }, 'Proposal bands');
    expect(r.version).toBe(1);
    await updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 });
    expect((await getSetting(t.db, 'ltv.bands')).safeBelowBps).toBe(9000);
    const hist = await settingHistory(t.db, 'ltv.bands');
    expect(hist.map((h) => h.version)).toEqual([2, 1]);
    expect(hist[0]!.createdByName).toBe('Senthil MD');
    const audit = await listAudit(t.db, { entityType: 'setting', entityId: 'ltv.bands' });
    expect(audit[1]!.reason).toBe('Proposal bands');
    expect(audit[1]!.before).toEqual({ safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 });
    expect((await listSettings(t.db)).find((s) => s.key === 'ltv.bands')?.version).toBe(2);
  });

  it('validates values', async () => {
    await expect(updateSetting(t.db, md.actor, 'ltv.bands', { safeBelowBps: 9000, watchBelowBps: 8000, highBelowBps: 12000 })).rejects.toThrow(ValidationError);
    await expect(updateSetting(t.db, md.actor, 'whatsapp.templates', { reminder: 'Dear {name}, pay {amount} now please' })).rejects.toThrow(ValidationError);
    await expect(updateSetting(t.db, md.actor, 'cash.limits', { receiptBlockAtPaise: '-5', loanCashBlockAtPaise: '2000000' })).rejects.toThrow(ValidationError);
    await expect(
      updateSetting(t.db, md.actor, 'loan.series', [
        { concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC ', nextNumber: 5971, padding: 0 },
        { concernCode: 'GRC', loanType: 'GOLD', prefix: 'G', nextNumber: 1, padding: 0 },
      ]),
    ).rejects.toThrow(ValidationError);
  });

  it('only MDs can change settings', async () => {
    const it_ = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    await expect(updateSetting(t.db, it_.actor, 'company', { name: 'x', legalName: 'y', address: '', phone: '', gstin: '' })).rejects.toThrow(ForbiddenError);
  });

  it('settings rows cannot be edited or deleted', async () => {
    await expect(t.db.execute(sql`UPDATE settings SET version = 99`)).rejects.toSatisfy(isRaisedException);
    await expect(t.db.delete(settings)).rejects.toSatisfy(isRaisedException);
  });

  it('reports a concurrent edit as a conflict', async () => {
    const value = { name: 'MMGC', legalName: 'Max O Max Gold Consulting Pvt. Ltd.', address: 'Coimbatore', phone: '', gstin: '' };
    const results = await Promise.allSettled([
      updateSetting(t.db, md.actor, 'company', value),
      updateSetting(t.db, md.actor, 'company', value),
    ]);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    for (const r of rejected) expect(r.reason).toBeInstanceOf(ConflictError);
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `pnpm vitest run --project platform`
Expected: FAIL.

- [ ] **Step 4: Implement the registry and service**

`packages/modules/platform/src/settings/registry.ts`:
```ts
import { z } from 'zod';
import { LOAN_TYPES, ltvBandsSchema } from '@mmgc/domain';

const paise = z.string().regex(/^\d+$/, 'Enter a whole amount in paise');

export const TEMPLATE_PLACEHOLDERS = ['name', 'staff', 'company', 'type', 'loan', 'due', 'months'] as const;

const template = z
  .string()
  .trim()
  .min(10, 'The message is too short')
  .max(1000)
  .refine(
    (s) => [...s.matchAll(/\{(\w+)\}/g)].every((m) => (TEMPLATE_PLACEHOLDERS as readonly string[]).includes(m[1]!)),
    { message: 'Use only these placeholders: {name} {staff} {company} {type} {loan} {due} {months}' },
  );

function def<S extends z.ZodType>(schema: S, defaultValue: z.output<S>) {
  return { schema, default: defaultValue };
}

/** Every business rule MMGC's admin can change. Add new keys here. */
export const SETTINGS = {
  company: def(
    z.object({
      name: z.string().trim().min(1, 'Enter the short name'),
      legalName: z.string().trim().min(1, 'Enter the legal name'),
      address: z.string().trim().max(300),
      phone: z.string().trim().max(30),
      gstin: z.string().trim().max(15),
    }),
    { name: 'MMGC', legalName: 'Max O Max Gold Consulting Pvt. Ltd.', address: 'Coimbatore, Tamil Nadu', phone: '', gstin: '' },
  ),
  'ltv.bands': def(ltvBandsSchema, { safeBelowBps: 9000, watchBelowBps: 10000, highBelowBps: 12000 }),
  'approval.limits': def(
    z.object({ ohMaxPaise: paise }),
    { ohMaxPaise: '20000000' }, // OH approves up to ₹2,00,000; above that the MD approves.
  ),
  'cash.limits': def(
    z.object({ receiptBlockAtPaise: paise, loanCashBlockAtPaise: paise }),
    // Block cash receipts of ₹2,00,000 or more; block cash loans/repayments of ₹20,000 or more.
    // Exact values must be confirmed with MMGC's chartered accountant.
    { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' },
  ),
  'gold.purities': def(
    z
      .array(z.object({ ppt: z.number().int().min(1).max(999), label: z.string().trim().min(1).max(40) }))
      .min(1, 'Keep at least one purity')
      .refine((l) => new Set(l.map((p) => p.ppt)).size === l.length, { message: 'Each purity can appear only once' }),
    [
      { ppt: 999, label: '999 · 24K' },
      { ppt: 916, label: '916 · 22K' },
      { ppt: 750, label: 'Ordinary' },
    ],
  ),
  'loan.series': def(
    z
      .array(
        z.object({
          concernCode: z.string().regex(/^[A-Z]{2,6}$/, 'Concern code like GRC'),
          loanType: z.enum(LOAN_TYPES),
          prefix: z.string().regex(/^[A-Z0-9 -]{0,10}$/, 'Capital letters, digits, space or dash'),
          nextNumber: z.number().int().min(1),
          padding: z.number().int().min(0).max(8),
        }),
      )
      .refine((l) => new Set(l.map((s) => `${s.concernCode}:${s.loanType}`)).size === l.length, {
        message: 'Each concern and loan type can have only one series',
      }),
    [],
  ),
  'whatsapp.templates': def(
    z.object({ reminder: template }),
    {
      reminder:
        'Dear {name}, this is {staff}{company}. Your {type} loan {loan} has ₹{due} due{months}. Please pay at the earliest. Thank you.',
    },
  ),
  'sla.hours': def(
    z.object({
      approvalOh: z.number().int().min(1).max(720),
      approvalMd: z.number().int().min(1).max(720),
      takeoverOpen: z.number().int().min(1).max(720),
      packetInTransit: z.number().int().min(1).max(72),
    }),
    { approvalOh: 24, approvalMd: 24, takeoverOpen: 48, packetInTransit: 4 },
  ),
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.output<(typeof SETTINGS)[K]['schema']>;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
```

`packages/modules/platform/src/settings/service.ts`:
```ts
import { desc, eq, isUniqueViolation, settings, sql, staff, type Db, type DbOrTx } from '@mmgc/db';
import { recordAudit } from '../audit';
import { ConflictError, NotFoundError, parseInput } from '../errors';
import { assertCan, type Actor } from '../permissions';
import { SETTINGS, SETTING_KEYS, type SettingKey, type SettingValue } from './registry';

export async function getSetting<K extends SettingKey>(db: DbOrTx, key: K): Promise<SettingValue<K>> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .orderBy(desc(settings.version))
    .limit(1);
  const d = SETTINGS[key];
  return (row ? d.schema.parse(row.value) : structuredClone(d.default)) as SettingValue<K>;
}

export async function listSettings(db: DbOrTx) {
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (s.key) s.key, s.version, s.value, s.created_at AS "updatedAt", st.name AS "updatedBy"
    FROM settings s LEFT JOIN staff st ON st.id = s.created_by
    ORDER BY s.key, s.version DESC`);
  const saved = new Map((rows.rows as { key: string; version: number; value: unknown; updatedAt: Date; updatedBy: string | null }[]).map((r) => [r.key, r]));
  return SETTING_KEYS.map((key) => {
    const r = saved.get(key);
    return {
      key,
      version: r?.version ?? 0,
      value: r ? SETTINGS[key].schema.parse(r.value) : structuredClone(SETTINGS[key].default),
      updatedAt: r ? new Date(r.updatedAt) : null,
      updatedBy: r?.updatedBy ?? null,
    };
  });
}

export async function updateSetting<K extends SettingKey>(
  db: Db,
  actor: Actor,
  key: K,
  value: unknown,
  reason?: string,
): Promise<{ version: number }> {
  assertCan(actor, 'settings.manage');
  const d = SETTINGS[key];
  if (!d) throw new NotFoundError('Unknown setting.');
  const parsed = parseInput(d.schema as never, value) as SettingValue<K>;
  try {
    return await db.transaction(async (tx) => {
      const [cur] = await tx
        .select()
        .from(settings)
        .where(eq(settings.key, key))
        .orderBy(desc(settings.version))
        .limit(1);
      const version = (cur?.version ?? 0) + 1;
      await tx.insert(settings).values({ key, version, value: parsed, createdBy: actor.staffId });
      await recordAudit(tx, {
        actorStaffId: actor.staffId,
        action: 'settings.updated',
        entityType: 'setting',
        entityId: key,
        before: cur?.value ?? d.default,
        after: parsed,
        reason: reason?.trim() || null,
      });
      return { version };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Someone else just changed this setting. Reload and try again.');
    throw e;
  }
}

export async function settingHistory(db: DbOrTx, key: SettingKey) {
  return db
    .select({ version: settings.version, value: settings.value, createdAt: settings.createdAt, createdByName: staff.name })
    .from(settings)
    .leftJoin(staff, eq(staff.id, settings.createdBy))
    .where(eq(settings.key, key))
    .orderBy(desc(settings.version));
}
```

`packages/modules/platform/src/settings/index.ts`:
```ts
export * from './registry';
export * from './service';
```

Append to `packages/modules/platform/src/index.ts`:
```ts
export * from './settings';
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run --project platform`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat(platform): versioned, append-only admin settings with validation

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Lending — versioned schemes and two-person gold-rate approval

**Files:**
- Create:
  - `packages/db/src/schema/lending.ts`
  - generated `packages/db/drizzle/0006_lending_config.sql`
  - custom `packages/db/drizzle/0007_scheme_versions_guard.sql`
  - `packages/modules/lending/package.json`
  - `packages/modules/lending/tsconfig.json`
  - `packages/modules/lending/vitest.config.ts`
  - `packages/modules/lending/src/index.ts`
  - `packages/modules/lending/src/schemes.ts`
  - `packages/modules/lending/src/gold-rates.ts`
- Modify:
  - `packages/db/src/schema/index.ts`
  - `packages/db/src/index.ts` (re-export `alias`)
- Test:
  - `packages/modules/lending/src/schemes.test.ts`
  - `packages/modules/lending/src/gold-rates.test.ts`

**Interfaces:**
- Consumes: `schemeConfigFor`, `LOAN_TYPES`, `todayIST`, `addDays`, `isIsoDate`, `divHalfUp` (domain); `assertCan`, `assertDifferentPeople`, `parseInput`, errors, `recordAudit`, `getSetting` (platform).
- Produces:
  - **Tables:**
    - `schemes` { id, code, name, concernId, loanType, active, createdAt }
    - `schemeVersions` { schemeId, version, config, createdBy, createdAt }, append-only
    - `goldRates` { id, rateDate, purity, ratePaisePerGram (bigint), status, proposedBy, proposedAt, decidedBy, decidedAt, note }
    - `loanTypeEnum`, `goldRateStatusEnum`
  - **Scheme types:** `interface SchemeSummary { id; code; name; concernId; concernCode; loanType; active; version; config: SchemeConfig }`
  - **Scheme services:**
    - `listSchemes(db): Promise<SchemeSummary[]>`
    - `getScheme(db, id): Promise<SchemeSummary & { versions: { version; config; createdAt; createdByName }[] }>`
    - `createScheme(db, actor, input): Promise<{ schemeId: string; version: 1 }>`
    - `addSchemeVersion(db, actor, schemeId, config): Promise<{ version: number }>`
    - `setSchemeActive(db, actor, schemeId, active)`
  - **Gold-rate types:**
    - `interface GoldRateRow { id; rateDate; purity; ratePaisePerGram: bigint; status; proposedBy; proposedByName; proposedAt; decidedBy; decidedByName; decidedAt; note }`
    - `interface CurrentGoldRate { id; purity; rateDate: string; ratePaisePerGram: bigint; decidedAt: Date }`
  - **Gold-rate services:**
    - `proposeGoldRate(db, actor, input: { rateDate; purity; ratePaisePerGram: string; note? }, now?): Promise<{ id; previousRatePaise: bigint|null; changeBps: number|null }>`
    - `decideGoldRate(db, actor, id, input: { decision: 'APPROVE'|'REJECT'; note? }, now?)`
    - `currentGoldRates(db, onDate: string): Promise<CurrentGoldRate[]>`
    - `listGoldRates(db, { from, to }): Promise<GoldRateRow[]>`
    - `pendingGoldRatesFor(db, actor): Promise<GoldRateRow[]>`: proposals this actor may approve

- [ ] **Step 1: Schema, migrations and alias export**

`packages/db/src/schema/lending.ts`:
```ts
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';
import { LOAN_TYPES } from '@mmgc/domain';
import { concerns, staff } from './org';

export const loanTypeEnum = pgEnum('loan_type', LOAN_TYPES);
export const goldRateStatusEnum = pgEnum('gold_rate_status', ['PROPOSED', 'APPROVED', 'REJECTED']);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const schemes = pgTable('schemes', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  concernId: uuid('concern_id').notNull().references(() => concerns.id),
  loanType: loanTypeEnum('loan_type').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Append-only. A loan pins the exact version it was booked under. */
export const schemeVersions = pgTable(
  'scheme_versions',
  {
    schemeId: uuid('scheme_id').notNull().references(() => schemes.id),
    version: integer('version').notNull(),
    config: jsonb('config').notNull(),
    createdBy: uuid('created_by').references(() => staff.id),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.schemeId, t.version] })],
);

export const goldRates = pgTable(
  'gold_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rateDate: date('rate_date', { mode: 'string' }).notNull(),
    purity: integer('purity').notNull(),
    ratePaisePerGram: bigint('rate_paise_per_gram', { mode: 'bigint' }).notNull(),
    status: goldRateStatusEnum('status').notNull().default('PROPOSED'),
    proposedBy: uuid('proposed_by').references(() => staff.id),
    proposedAt: ts('proposed_at').notNull().defaultNow(),
    decidedBy: uuid('decided_by').references(() => staff.id),
    decidedAt: ts('decided_at'),
    note: text('note'),
  },
  (t) => [
    index('gold_rates_date_purity_idx').on(t.rateDate, t.purity),
    check('gold_rates_positive', sql`${t.ratePaisePerGram} > 0`),
    check('gold_rates_two_person', sql`${t.decidedBy} IS NULL OR ${t.proposedBy} IS NULL OR ${t.decidedBy} <> ${t.proposedBy}`),
  ],
);
```

Append to `packages/db/src/schema/index.ts`:
```ts
export * from './lending';
```

Append to `packages/db/src/index.ts`:
```ts
export { alias } from 'drizzle-orm/pg-core';
```

Run:
```bash
pnpm --filter @mmgc/db exec drizzle-kit generate --name=lending_config
pnpm --filter @mmgc/db exec drizzle-kit generate --custom --name=scheme_versions_guard
```

Fill `packages/db/drizzle/0007_scheme_versions_guard.sql`:
```sql
CREATE TRIGGER scheme_versions_no_change BEFORE UPDATE OR DELETE ON scheme_versions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER scheme_versions_no_truncate BEFORE TRUNCATE ON scheme_versions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
```

- [ ] **Step 2: Package skeleton**

`packages/modules/lending/package.json`:
```json
{
  "name": "@mmgc/lending",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "typecheck": "tsc --noEmit -p tsconfig.json" }
}
```

Run: `pnpm --filter @mmgc/lending add @mmgc/domain@workspace:* @mmgc/db@workspace:* @mmgc/platform@workspace:* zod@^4`

`packages/modules/lending/tsconfig.json`:
```json
{ "extends": "../../../tsconfig.base.json", "include": ["src"] }
```

`packages/modules/lending/vitest.config.ts`:
```ts
import { defineProject } from 'vitest/config';
import { DB_GLOBAL_SETUP, TEST_ENV } from '../../../vitest.shared';

export default defineProject({
  test: {
    name: 'lending',
    environment: 'node',
    globalSetup: [DB_GLOBAL_SETUP],
    env: TEST_ENV,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
```

- [ ] **Step 3: Write the failing tests**

`packages/modules/lending/src/schemes.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { isRaisedException, sql } from '@mmgc/db';
import { ConflictError, ForbiddenError, ValidationError } from '@mmgc/platform';
import { makeStaff, seedConcern } from '@mmgc/platform/testing';
import type { SchemeConfig } from '@mmgc/domain';
import { addSchemeVersion, createScheme, getScheme, listSchemes, setSchemeActive } from './index';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
let concernId: string;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'MD One' });
  concernId = (await seedConcern(t.db, 'GRC')).id;
});
afterAll(async () => { await t.drop(); });

const gold: SchemeConfig = {
  interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'CALENDAR', partMonth: 'ROUND_UP', minimumDays: 15,
  graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12,
  maxLtvBps: 7500, ratePerGramPaise: { '916': '650000' }, emiMethod: null,
};

describe('schemes', () => {
  it('creates a scheme at version 1 and lists it', async () => {
    const r = await createScheme(t.db, md.actor, { code: 'grc-3', name: 'GRC 3% monthly', concernId, loanType: 'GOLD', config: gold });
    expect(r.version).toBe(1);
    const list = await listSchemes(t.db);
    expect(list[0]).toMatchObject({ code: 'GRC-3', concernCode: 'GRC', version: 1, active: true });
    expect(list[0]!.config.rateBps).toBe(300);
  });

  it('adds versions without changing old ones', async () => {
    const [s] = await listSchemes(t.db);
    const v2 = await addSchemeVersion(t.db, md.actor, s!.id, { ...gold, rateBps: 275 });
    expect(v2.version).toBe(2);
    const full = await getScheme(t.db, s!.id);
    expect(full.config.rateBps).toBe(275);
    expect(full.versions.map((v) => [v.version, (v.config as SchemeConfig).rateBps])).toEqual([[2, 275], [1, 300]]);
    await expect(t.db.execute(sql`UPDATE scheme_versions SET version = 9`)).rejects.toSatisfy(isRaisedException);
  });

  it('rejects bad config, unknown purity, duplicate code and non-MD', async () => {
    await expect(createScheme(t.db, md.actor, { code: 'X1', name: 'Bad', concernId, loanType: 'GOLD', config: { ...gold, ratePerGramPaise: {} } }))
      .rejects.toSatisfy((e: unknown) => e instanceof ValidationError && 'ratePerGramPaise' in e.fieldErrors);
    await expect(createScheme(t.db, md.actor, { code: 'X2', name: 'Bad purity', concernId, loanType: 'GOLD', config: { ...gold, ratePerGramPaise: { '585': '100' } } }))
      .rejects.toThrow(/purity/i);
    await expect(createScheme(t.db, md.actor, { code: 'GRC-3', name: 'Dup', concernId, loanType: 'GOLD', config: gold })).rejects.toThrow(ConflictError);
    const oh = await makeStaff(t.db, { roles: ['OH'] });
    await expect(createScheme(t.db, oh.actor, { code: 'X3', name: 'x', concernId, loanType: 'GOLD', config: gold })).rejects.toThrow(ForbiddenError);
  });

  it('can be deactivated', async () => {
    const [s] = await listSchemes(t.db);
    await setSchemeActive(t.db, md.actor, s!.id, false);
    expect((await getScheme(t.db, s!.id)).active).toBe(false);
  });
});
```

`packages/modules/lending/src/gold-rates.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, TwoPersonViolation, ValidationError } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { currentGoldRates, decideGoldRate, listGoldRates, pendingGoldRatesFor, proposeGoldRate } from './index';

let t: TestDb;
let md1: Awaited<ReturnType<typeof makeStaff>>;
let md2: Awaited<ReturnType<typeof makeStaff>>;
let oh: Awaited<ReturnType<typeof makeStaff>>;
const now = new Date('2026-11-27T04:00:00Z'); // 09:30 IST
beforeAll(async () => {
  t = await createTestDb();
  md1 = await makeStaff(t.db, { roles: ['MD'], name: 'MD One' });
  md2 = await makeStaff(t.db, { roles: ['MD'], name: 'MD Two' });
  oh = await makeStaff(t.db, { roles: ['OH'], name: 'Ops Head' });
});
afterAll(async () => { await t.drop(); });

describe('gold rates', () => {
  it('OH proposes, MD approves, and it becomes the current rate', async () => {
    const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '724000' }, now);
    expect(p.previousRatePaise).toBeNull();
    expect(await currentGoldRates(t.db, '2026-11-27')).toEqual([]);
    expect((await pendingGoldRatesFor(t.db, md1.actor)).map((r) => r.id)).toContain(p.id);
    await decideGoldRate(t.db, md1.actor, p.id, { decision: 'APPROVE' }, now);
    const cur = await currentGoldRates(t.db, '2026-11-27');
    expect(cur).toHaveLength(1);
    expect(cur[0]).toMatchObject({ purity: 916, ratePaisePerGram: 724000n, rateDate: '2026-11-27' });
  });

  it('the proposer can never approve their own rate', async () => {
    const p = await proposeGoldRate(t.db, md1.actor, { rateDate: '2026-11-27', purity: 999, ratePaisePerGram: '790000' }, now);
    expect((await pendingGoldRatesFor(t.db, md1.actor)).map((r) => r.id)).not.toContain(p.id);
    await expect(decideGoldRate(t.db, md1.actor, p.id, { decision: 'APPROVE' }, now)).rejects.toThrow(TwoPersonViolation);
    await decideGoldRate(t.db, md2.actor, p.id, { decision: 'APPROVE' }, now);
    await expect(decideGoldRate(t.db, md2.actor, p.id, { decision: 'REJECT' }, now)).rejects.toThrow(ConflictError);
  });

  it('shows the change from the previous rate and ignores rejected proposals', async () => {
    const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-28', purity: 916, ratePaisePerGram: '760200' }, now);
    expect(p.previousRatePaise).toBe(724000n);
    expect(p.changeBps).toBe(500);
    await decideGoldRate(t.db, md1.actor, p.id, { decision: 'REJECT', note: 'Typo' }, now);
    const cur = await currentGoldRates(t.db, '2026-11-28');
    expect(cur.find((r) => r.purity === 916)?.ratePaisePerGram).toBe(724000n);
    const list = await listGoldRates(t.db, { from: '2026-11-27', to: '2026-11-28' });
    expect(list.find((r) => r.id === p.id)).toMatchObject({ status: 'REJECTED', proposedByName: 'Ops Head', decidedByName: 'MD One' });
  });

  it('validates date window, purity and permissions', async () => {
    await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-12-05', purity: 916, ratePaisePerGram: '1' }, now)).rejects.toThrow(ValidationError);
    await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 585, ratePaisePerGram: '1' }, now)).rejects.toThrow(/purity/i);
    await expect(proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '0' }, now)).rejects.toThrow(ValidationError);
    const c = await makeStaff(t.db, { roles: ['COLLECTION'] });
    await expect(proposeGoldRate(t.db, c.actor, { rateDate: '2026-11-27', purity: 916, ratePaisePerGram: '1' }, now)).rejects.toThrow(ForbiddenError);
    const p = await proposeGoldRate(t.db, oh.actor, { rateDate: '2026-11-27', purity: 750, ratePaisePerGram: '540000' }, now);
    await expect(decideGoldRate(t.db, oh.actor, p.id, { decision: 'APPROVE' }, now)).rejects.toThrow(ForbiddenError);
  });
});
```

- [ ] **Step 4: Run the tests to verify they fail**

Run: `pnpm vitest run --project lending`
Expected: FAIL.

- [ ] **Step 5: Implement schemes**

`packages/modules/lending/src/schemes.ts`:
```ts
import { z } from 'zod';
import {
  concerns, desc, eq, isUniqueViolation, schemeVersions, schemes, staff, type Db, type DbOrTx,
} from '@mmgc/db';
import { LOAN_TYPES, schemeConfigFor, type LoanType, type SchemeConfig } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';

export interface SchemeSummary {
  id: string;
  code: string;
  name: string;
  concernId: string;
  concernCode: string;
  loanType: LoanType;
  active: boolean;
  version: number;
  config: SchemeConfig;
}

const baseSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, 'Use 2–20 capital letters, digits or dashes'),
  name: z.string().trim().min(2, 'Enter the scheme name').max(80),
  concernId: z.uuid('Pick a concern'),
  loanType: z.enum(LOAN_TYPES, 'Pick a loan type'),
});

async function validateConfig(db: DbOrTx, loanType: LoanType, config: unknown): Promise<SchemeConfig> {
  const parsed = parseInput(schemeConfigFor(loanType), config);
  const purities = new Set((await getSetting(db, 'gold.purities')).map((p) => String(p.ppt)));
  const unknown = Object.keys(parsed.ratePerGramPaise).filter((k) => !purities.has(k));
  if (unknown.length) {
    throw new ValidationError(`Purity ${unknown.join(', ')} is not in the purity list. Add it in Settings first.`, {
      ratePerGramPaise: 'Use only purities from Settings',
    });
  }
  return parsed;
}

export async function listSchemes(db: DbOrTx): Promise<SchemeSummary[]> {
  const rows = await db
    .select({ s: schemes, concernCode: concerns.code })
    .from(schemes)
    .innerJoin(concerns, eq(concerns.id, schemes.concernId))
    .orderBy(schemes.code);
  const latest = await db
    .selectDistinctOn([schemeVersions.schemeId], { schemeId: schemeVersions.schemeId, version: schemeVersions.version, config: schemeVersions.config })
    .from(schemeVersions)
    .orderBy(schemeVersions.schemeId, desc(schemeVersions.version));
  const byId = new Map(latest.map((v) => [v.schemeId, v]));
  return rows.map(({ s, concernCode }) => {
    const v = byId.get(s.id);
    return {
      id: s.id, code: s.code, name: s.name, concernId: s.concernId, concernCode, loanType: s.loanType,
      active: s.active, version: v?.version ?? 0, config: v?.config as SchemeConfig,
    };
  });
}

export async function getScheme(db: DbOrTx, id: string) {
  const summary = (await listSchemes(db)).find((s) => s.id === id);
  if (!summary) throw new NotFoundError('This scheme was not found.');
  const versions = await db
    .select({ version: schemeVersions.version, config: schemeVersions.config, createdAt: schemeVersions.createdAt, createdByName: staff.name })
    .from(schemeVersions)
    .leftJoin(staff, eq(staff.id, schemeVersions.createdBy))
    .where(eq(schemeVersions.schemeId, id))
    .orderBy(desc(schemeVersions.version));
  return { ...summary, versions };
}

export async function createScheme(
  db: Db,
  actor: Actor,
  input: { code: unknown; name: unknown; concernId: unknown; loanType: unknown; config: unknown },
): Promise<{ schemeId: string; version: 1 }> {
  assertCan(actor, 'schemes.manage');
  const base = parseInput(baseSchema, input);
  const config = await validateConfig(db, base.loanType, input.config);
  try {
    return await db.transaction(async (tx) => {
      const [concern] = await tx.select({ id: concerns.id }).from(concerns).where(eq(concerns.id, base.concernId));
      if (!concern) throw new ValidationError('Pick a concern', { concernId: 'Pick a concern' });
      const [s] = await tx.insert(schemes).values(base).returning({ id: schemes.id });
      await tx.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config, createdBy: actor.staffId });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'scheme.created', entityType: 'scheme', entityId: s!.id, after: { ...base, config } });
      return { schemeId: s!.id, version: 1 as const };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(`Scheme code ${base.code} is already used.`);
    throw e;
  }
}

export async function addSchemeVersion(db: Db, actor: Actor, schemeId: string, config: unknown): Promise<{ version: number }> {
  assertCan(actor, 'schemes.manage');
  const [s] = await db.select().from(schemes).where(eq(schemes.id, schemeId));
  if (!s) throw new NotFoundError('This scheme was not found.');
  const parsed = await validateConfig(db, s.loanType, config);
  try {
    return await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(schemeVersions).where(eq(schemeVersions.schemeId, schemeId)).orderBy(desc(schemeVersions.version)).limit(1);
      const version = (cur?.version ?? 0) + 1;
      await tx.insert(schemeVersions).values({ schemeId, version, config: parsed, createdBy: actor.staffId });
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'scheme.version_added', entityType: 'scheme', entityId: schemeId, before: cur?.config, after: parsed });
      return { version };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('Someone else just changed this scheme. Reload and try again.');
    throw e;
  }
}

export async function setSchemeActive(db: Db, actor: Actor, schemeId: string, active: boolean): Promise<void> {
  assertCan(actor, 'schemes.manage');
  await db.transaction(async (tx) => {
    const updated = await tx.update(schemes).set({ active }).where(eq(schemes.id, schemeId)).returning({ id: schemes.id });
    if (updated.length === 0) throw new NotFoundError('This scheme was not found.');
    await recordAudit(tx, { actorStaffId: actor.staffId, action: active ? 'scheme.activated' : 'scheme.deactivated', entityType: 'scheme', entityId: schemeId });
  });
}
```

- [ ] **Step 6: Implement gold rates**

`packages/modules/lending/src/gold-rates.ts`:
```ts
import { z } from 'zod';
import { alias, and, desc, eq, gte, isNull, lte, ne, or, goldRates, staff, type Db, type DbOrTx } from '@mmgc/db';
import { addDays, divHalfUp, isIsoDate, todayIST } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, getSetting, parseInput,
  recordAudit, type Actor,
} from '@mmgc/platform';

export interface GoldRateRow {
  id: string;
  rateDate: string;
  purity: number;
  ratePaisePerGram: bigint;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  proposedBy: string | null;
  proposedByName: string | null;
  proposedAt: Date;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: Date | null;
  note: string | null;
}

export interface CurrentGoldRate {
  id: string;
  purity: number;
  rateDate: string;
  ratePaisePerGram: bigint;
  decidedAt: Date;
}

const proposeSchema = z.object({
  rateDate: z.string().refine(isIsoDate, 'Pick a date'),
  purity: z.coerce.number().int(),
  ratePaisePerGram: z
    .string()
    .regex(/^\d+$/, 'Enter the rate per gram')
    .transform((v) => BigInt(v))
    .refine((v) => v > 0n, 'The rate must be more than 0'),
  note: z.string().trim().max(300).optional(),
});
const decideSchema = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(300).optional() });

export async function currentGoldRates(db: DbOrTx, onDate: string): Promise<CurrentGoldRate[]> {
  const rows = await db
    .selectDistinctOn([goldRates.purity], {
      id: goldRates.id, purity: goldRates.purity, rateDate: goldRates.rateDate,
      ratePaisePerGram: goldRates.ratePaisePerGram, decidedAt: goldRates.decidedAt,
    })
    .from(goldRates)
    .where(and(eq(goldRates.status, 'APPROVED'), lte(goldRates.rateDate, onDate)))
    .orderBy(goldRates.purity, desc(goldRates.rateDate), desc(goldRates.decidedAt));
  return rows.map((r) => ({ ...r, decidedAt: r.decidedAt! }));
}

const proposer = alias(staff, 'proposer');
const decider = alias(staff, 'decider');

function selectRows(db: DbOrTx) {
  return db
    .select({
      id: goldRates.id, rateDate: goldRates.rateDate, purity: goldRates.purity, ratePaisePerGram: goldRates.ratePaisePerGram,
      status: goldRates.status, proposedBy: goldRates.proposedBy, proposedByName: proposer.name, proposedAt: goldRates.proposedAt,
      decidedBy: goldRates.decidedBy, decidedByName: decider.name, decidedAt: goldRates.decidedAt, note: goldRates.note,
    })
    .from(goldRates)
    .leftJoin(proposer, eq(proposer.id, goldRates.proposedBy))
    .leftJoin(decider, eq(decider.id, goldRates.decidedBy));
}

export async function listGoldRates(db: DbOrTx, f: { from: string; to: string }): Promise<GoldRateRow[]> {
  return selectRows(db)
    .where(and(gte(goldRates.rateDate, f.from), lte(goldRates.rateDate, f.to)))
    .orderBy(desc(goldRates.rateDate), goldRates.purity, desc(goldRates.proposedAt));
}

export async function pendingGoldRatesFor(db: DbOrTx, actor: Actor): Promise<GoldRateRow[]> {
  if (!can(actor.roles, 'goldRate.approve')) return [];
  return selectRows(db)
    // System-proposed rates (proposedBy NULL) are approvable by any MD.
    .where(and(eq(goldRates.status, 'PROPOSED'), or(isNull(goldRates.proposedBy), ne(goldRates.proposedBy, actor.staffId))))
    .orderBy(goldRates.proposedAt);
}

export async function proposeGoldRate(
  db: Db,
  actor: Actor,
  input: unknown,
  now = new Date(),
): Promise<{ id: string; previousRatePaise: bigint | null; changeBps: number | null }> {
  assertCan(actor, 'goldRate.propose');
  const data = parseInput(proposeSchema, input);
  const today = todayIST(now);
  if (data.rateDate > addDays(today, 1) || data.rateDate < addDays(today, -7)) {
    throw new ValidationError('The rate date must be within the last 7 days, today or tomorrow.', { rateDate: 'Pick a date near today' });
  }
  const purities = await getSetting(db, 'gold.purities');
  if (!purities.some((p) => p.ppt === data.purity)) {
    throw new ValidationError('Pick a purity from the list.', { purity: 'Pick a purity from the list' });
  }
  const prev = (await currentGoldRates(db, data.rateDate)).find((r) => r.purity === data.purity) ?? null;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(goldRates)
      .values({ rateDate: data.rateDate, purity: data.purity, ratePaisePerGram: data.ratePaisePerGram, proposedBy: actor.staffId, proposedAt: now, note: data.note ?? null })
      .returning({ id: goldRates.id });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'goldRate.proposed', entityType: 'goldRate', entityId: row!.id, after: data });
    const previousRatePaise = prev?.ratePaisePerGram ?? null;
    const changeBps = previousRatePaise
      ? Number(divHalfUp((data.ratePaisePerGram - previousRatePaise) * 10_000n, previousRatePaise))
      : null;
    return { id: row!.id, previousRatePaise, changeBps };
  });
}

export async function decideGoldRate(db: Db, actor: Actor, id: string, input: unknown, now = new Date()): Promise<void> {
  assertCan(actor, 'goldRate.approve');
  const data = parseInput(decideSchema, input);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(goldRates).where(eq(goldRates.id, id)).for('update');
    if (!row) throw new NotFoundError('This gold rate was not found.');
    if (row.status !== 'PROPOSED') throw new ConflictError('This rate has already been decided.');
    assertDifferentPeople(row.proposedBy, actor.staffId, 'propose and approve the same gold rate');
    const status = data.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await tx.update(goldRates).set({ status, decidedBy: actor.staffId, decidedAt: now, note: data.note ?? row.note }).where(eq(goldRates.id, id));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: status === 'APPROVED' ? 'goldRate.approved' : 'goldRate.rejected',
      entityType: 'goldRate', entityId: id, before: { status: row.status }, after: { status }, reason: data.note ?? null,
    });
  });
}
```

`packages/modules/lending/src/index.ts`:
```ts
export * from './schemes';
export * from './gold-rates';
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `pnpm vitest run --project lending && pnpm test`
Expected: PASS everywhere.

- [ ] **Step 8: Typecheck, lint and commit**

Run: `pnpm typecheck && pnpm lint`

```bash
git add -A
git commit -m "feat(lending): versioned schemes and two-person gold rate approval

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review notes (1B)

**Spec coverage:**
- PIN login, lockout and sessions: Task 7
- TOTP for key roles and PIN change: Task 8
- 14 roles, MD-only privileged roles and at-least-one-MD: Task 9
- Branches and concerns (multi-branch-ready): Task 9
- Admin settings (LTV bands, approval limits, cash limits, purities, loan series, templates, SLA): Task 10
- Schemes with daily/monthly interest options, versioned: Task 11
- Daily gold rate with MD approval and two-person rule: Task 11
- Audit of every change: Tasks 7–11

Passkeys are in 1D.
