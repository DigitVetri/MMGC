import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { staff } from './org';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** id = sha256(hex) of the session token; the token itself is never stored. */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    staffId: uuid('staff_id').notNull().references(() => staff.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    mfaVerified: boolean('mfa_verified').notNull().default(false),
    ip: text('ip'),
    userAgent: text('user_agent'),
    revokedAt: ts('revoked_at'),
    /**
     * Stage 4: the server-made device id (httpOnly cookie mmgc_device, set at sign-in) copied to the session, so
     * "another person on another device" (hand-overs, audits, openings) is checked against the server's value, never the
     * request body. Null for sessions created before Stage 4 (custody steps then ask to sign in again).
     */
    deviceId: text('device_id'),
  },
  (t) => [index('sessions_staff_idx').on(t.staffId), check('sessions_device_id', sql`${t.deviceId} IS NULL OR ${t.deviceId} ~ '^[A-Za-z0-9_-]{16,64}$'`)],
);

/** WebAuthn credentials ("fingerprint / Face ID unlock"). id = base64url credential id. */
export const passkeys = pgTable(
  'passkeys',
  {
    id: text('id').primaryKey(),
    staffId: uuid('staff_id').notNull().references(() => staff.id, { onDelete: 'cascade' }),
    publicKey: text('public_key').notNull(),
    counter: bigint('counter', { mode: 'number' }).notNull().default(0),
    transports: text('transports').array().notNull().default([]),
    deviceName: text('device_name').notNull().default(''),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [index('passkeys_staff_idx').on(t.staffId)],
);

export const authChallenges = pgTable('auth_challenges', {
  id: uuid('id').primaryKey().defaultRandom(),
  purpose: text('purpose').notNull(),
  challenge: text('challenge').notNull(),
  staffId: uuid('staff_id').references(() => staff.id, { onDelete: 'cascade' }),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const authAttemptKindEnum = pgEnum('auth_attempt_kind', ['PIN', 'TOTP', 'PASSKEY_START', 'PASSKEY']);

/** D9: every sign-in attempt by IP, for per-IP throttling and lock alerts. Pruned by the worker. */
export const authAttempts = pgTable(
  'auth_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: authAttemptKindEnum('kind').notNull(),
    /** Client IP (null when unknown — then only per-staff limits apply). */
    ip: text('ip'),
    staffId: uuid('staff_id').references(() => staff.id, { onDelete: 'cascade' }),
    ok: boolean('ok').notNull(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [index('auth_attempts_ip_idx').on(t.ip, t.kind, t.at), index('auth_attempts_at_idx').on(t.at)],
);
