import { sql } from 'drizzle-orm';
import {
  bigint, boolean, check, integer, pgEnum, pgTable, primaryKey, text, timestamp, uuid, doublePrecision,
} from 'drizzle-orm/pg-core';
import { DEPARTMENTS, ROLES } from '@mmgc/domain';

export const roleEnum = pgEnum('staff_role', ROLES);
export const departmentEnum = pgEnum('department', DEPARTMENTS);

const createdAt = () => timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();

export const branches = pgTable('branches', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  address: text('address').notNull().default(''),
  active: boolean('active').notNull().default(true),
  /** Stage 9 · B: the office location for attendance (set by an MD or HR); null → punches recorded and flagged. */
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  createdAt: createdAt(),
});

export const concerns = pgTable('concerns', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const staff = pgTable(
  'staff',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    mobile: text('mobile').notNull().unique(),
    pinHash: text('pin_hash').notNull(),
    pinIsStarter: boolean('pin_is_starter').notNull().default(true),
    failedPinAttempts: integer('failed_pin_attempts').notNull().default(0),
    failedTotpAttempts: integer('failed_totp_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true, mode: 'date' }),
    /** D9 escalation level: how many times the account has been locked recently (15 min -> 1 h -> 24 h). */
    lockCount: integer('lock_count').notNull().default(0),
    lastLockedAt: timestamp('last_locked_at', { withTimezone: true, mode: 'date' }),
    totpSecretEnc: text('totp_secret_enc'),
    totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true, mode: 'date' }),
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    department: departmentEnum('department').notNull(),
    isDepartmentHead: boolean('is_department_head').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [check('staff_mobile_format', sql`${t.mobile} ~ '^[6-9][0-9]{9}$'`)],
);

export const staffRoles = pgTable(
  'staff_roles',
  {
    staffId: uuid('staff_id').notNull().references(() => staff.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.role] })],
);
