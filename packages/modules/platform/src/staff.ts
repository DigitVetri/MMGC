import { z } from 'zod';
import {
  and, branches, eq, ilike, inArray, passkeys, isForeignKeyViolation, isUniqueViolation, ne, or, sql, staff, staffRoles, type DbOrTx,
} from '@mmgc/db';
import { DEPARTMENTS, ROLES, normalizeMobile, type Department, type Role } from '@mmgc/domain';
import { recordAudit } from './audit';
import { clearLockEscalation } from './auth/login';
import { generateStarterPin, hashPin } from './auth/pin';
import { revokeAllSessions, rolesOf } from './auth/sessions';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, parseInput } from './errors';
import { PRIVILEGED_ROLES, PRIVILEGED_ROLES_MESSAGE, assertCan, canAssignRoles, type Actor } from './permissions';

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
  passkeyCount: number;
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
const rolesField = z.array(z.enum(ROLES)).min(1, 'Pick at least one role').transform((r) => [...new Set(r)]);
const createSchema = detailsSchema.extend({
  mobile: mobileField,
  roles: rolesField,
});
const rolesSchema = rolesField;

async function hydrate(db: DbOrTx, rows: { st: typeof staff.$inferSelect; branchName: string }[]): Promise<StaffRow[]> {
  const ids = rows.map((r) => r.st.id);
  const roleRows = ids.length
    ? await db.select().from(staffRoles).where(inArray(staffRoles.staffId, ids))
    : [];
  const pkRows = ids.length
    ? await db.select({ staffId: passkeys.staffId, n: sql<number>`count(*)::int` }).from(passkeys).where(inArray(passkeys.staffId, ids)).groupBy(passkeys.staffId)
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
    passkeyCount: pkRows.find((r) => r.staffId === st.id)?.n ?? 0,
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
    conds.push(or(ilike(staff.name, `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`), ...(digits.length >= 3 ? [ilike(staff.mobile, `%${digits}%`)] : [])));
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

/** IT/HR may manage ordinary staff; anyone holding a privileged role (see PRIVILEGED_ROLES) can only be changed by an MD. */
async function assertMayManage(db: DbOrTx, actor: Actor, targetId: string): Promise<Role[]> {
  assertCan(actor, 'admin.staff.manage');
  const roles = await rolesOf(db, targetId);
  if (!canAssignRoles(actor.roles, roles)) throw new ForbiddenError(PRIVILEGED_ROLES_MESSAGE);
  return roles;
}

const MD_LOCK_KEY = 727360010;

/** Deletes every passkey of a staff member; returns how many were removed. Call inside a transaction. */
async function deletePasskeys(tx: DbOrTx, staffId: string): Promise<number> {
  const rows = await tx.delete(passkeys).where(eq(passkeys.staffId, staffId)).returning({ id: passkeys.id });
  return rows.length;
}

/** Serialises MD-removing changes so two MDs cannot remove each other at once. Call inside a transaction. */
async function lockMdChanges(tx: DbOrTx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${MD_LOCK_KEY})`);
}

const PICK_BRANCH = () => new ValidationError('Pick a branch', { branchId: 'Pick a branch' });
const staffNotFound = () => new NotFoundError('This staff member was not found.');

async function assertStaffExists(db: DbOrTx, id: string): Promise<void> {
  const [r] = await db.select({ id: staff.id }).from(staff).where(eq(staff.id, id)).limit(1);
  if (!r) throw staffNotFound();
}

async function assertActiveBranch(db: DbOrTx, branchId: string): Promise<void> {
  const [b] = await db.select({ active: branches.active }).from(branches).where(eq(branches.id, branchId));
  if (!b?.active) throw PICK_BRANCH();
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

export async function createStaff(db: DbOrTx, actor: Actor, input: unknown): Promise<{ staffId: string; starterPin: string }> {
  assertCan(actor, 'admin.staff.manage');
  const data = parseInput(createSchema, input);
  if (!canAssignRoles(actor.roles, data.roles)) throw new ForbiddenError(PRIVILEGED_ROLES_MESSAGE);
  const starterPin = generateStarterPin();
  const pinHash = await hashPin(starterPin);
  try {
    return await db.transaction(async (tx) => {
      await assertActiveBranch(tx, data.branchId);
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
      await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'staff.created', entityType: 'staff', entityId: row!.id, after: data });
      return { staffId: row!.id, starterPin };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('A staff member with this mobile number already exists.');
    if (isForeignKeyViolation(e)) throw PICK_BRANCH();
    throw e;
  }
}

export async function updateStaff(db: DbOrTx, actor: Actor, staffId: string, input: unknown): Promise<void> {
  assertCan(actor, 'admin.staff.manage');
  const data = parseInput(detailsSchema, input);
  if (actor.staffId === staffId) throw new ForbiddenError('You cannot change your own staff record. Ask another admin.');
  // Known limitation (documented, not fixed): the actor's roles come from the caller's session and are not
  // re-read under a lock, and the target row is not locked FOR UPDATE here; a concurrent role change on the
  // target can interleave with this edit. Details edits are low-risk, so we accept this.
  await db.transaction(async (tx) => {
    await assertMayManage(tx, actor, staffId);
    const before = await getStaff(tx, staffId);
    await assertActiveBranch(tx, data.branchId);
    await tx.update(staff).set({ ...data, updatedAt: new Date() }).where(eq(staff.id, staffId));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, ip: actor.ip, action: 'staff.updated', entityType: 'staff', entityId: staffId,
      before: { name: before.name, branchId: before.branchId, department: before.department, isDepartmentHead: before.isDepartmentHead },
      after: data,
    });
  });
}

export async function setStaffRoles(db: DbOrTx, actor: Actor, staffId: string, roles: unknown): Promise<void> {
  const next = parseInput(rolesSchema, roles);
  assertCan(actor, 'admin.staff.manage');
  if (actor.staffId === staffId) throw new ForbiddenError('You cannot change your own roles. Ask another admin.');
  await db.transaction(async (tx) => {
    await lockMdChanges(tx);
    await assertStaffExists(tx, staffId);
    const current = await assertMayManage(tx, actor, staffId);
    if (!canAssignRoles(actor.roles, next)) throw new ForbiddenError(PRIVILEGED_ROLES_MESSAGE);
    if (current.includes('MD') && !next.includes('MD')) await assertAnotherActiveMd(tx, staffId);
    await tx.delete(staffRoles).where(eq(staffRoles.staffId, staffId));
    await tx.insert(staffRoles).values(next.map((role) => ({ staffId, role })));
    await revokeAllSessions(tx, staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'staff.roles_changed', entityType: 'staff', entityId: staffId, before: current, after: next });
  });
}

export async function setStaffActive(db: DbOrTx, actor: Actor, staffId: string, active: boolean): Promise<void> {
  assertCan(actor, 'admin.staff.manage');
  if (actor.staffId === staffId) throw new ForbiddenError('You cannot deactivate your own account.');
  await db.transaction(async (tx) => {
    await lockMdChanges(tx);
    await assertStaffExists(tx, staffId);
    const roles = await assertMayManage(tx, actor, staffId);
    if (!active && roles.includes('MD')) await assertAnotherActiveMd(tx, staffId);
    await tx.update(staff).set({ active, updatedAt: new Date() }).where(eq(staff.id, staffId));
    let removed = 0;
    if (!active) {
      await revokeAllSessions(tx, staffId);
      removed = await deletePasskeys(tx, staffId);
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, ip: actor.ip, action: active ? 'staff.activated' : 'staff.deactivated', entityType: 'staff', entityId: staffId,
      ...(active ? {} : { after: { passkeysRemoved: removed } }),
    });
  });
}

/**
 * Stage 9 · F: a leaver's access goes in the caller's transaction (the exit service checks who may mark an exit). Sign-in is
 * refused from now on and every session and passkey goes. The last active MD is never removed.
 */
export async function removeAccessForExit(tx: DbOrTx, actor: Actor, staffId: string): Promise<void> {
  if (actor.staffId === staffId) throw new ForbiddenError('You cannot mark your own exit.');
  await lockMdChanges(tx);
  await assertStaffExists(tx, staffId);
  const roles = await rolesOf(tx, staffId);
  if (roles.includes('MD')) await assertAnotherActiveMd(tx, staffId);
  await tx.update(staff).set({ active: false, updatedAt: new Date() }).where(eq(staff.id, staffId));
  await revokeAllSessions(tx, staffId);
  const removed = await deletePasskeys(tx, staffId);
  await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'staff.deactivated', entityType: 'staff', entityId: staffId, reason: 'Exit', after: { passkeysRemoved: removed } });
}

export async function resetStaffPin(db: DbOrTx, actor: Actor, staffId: string): Promise<{ starterPin: string }> {
  assertCan(actor, 'admin.staff.manage');
  if (actor.staffId === staffId) throw new ForbiddenError('Use "Change PIN" on your own account.');
  const starterPin = generateStarterPin();
  const pinHash = await hashPin(starterPin);
  await db.transaction(async (tx) => {
    await assertStaffExists(tx, staffId);
    await assertMayManage(tx, actor, staffId);
    await tx.update(staff).set({ pinHash, pinIsStarter: true, failedPinAttempts: 0, failedTotpAttempts: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(staff.id, staffId));
    await revokeAllSessions(tx, staffId);
    await clearLockEscalation(tx, staffId, actor.staffId);
    const removed = await deletePasskeys(tx, staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'staff.pin_reset', entityType: 'staff', entityId: staffId, after: { passkeysRemoved: removed } });
  });
  return { starterPin };
}

export async function resetStaffTotp(db: DbOrTx, actor: Actor, staffId: string): Promise<void> {
  if (actor.staffId === staffId) throw new ForbiddenError('Ask another admin to reset your 2-step verification.');
  assertCan(actor, 'admin.staff.manage');
  await db.transaction(async (tx) => {
    await assertStaffExists(tx, staffId);
    await assertMayManage(tx, actor, staffId);
    await tx.update(staff).set({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null, failedPinAttempts: 0, failedTotpAttempts: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(staff.id, staffId));
    await revokeAllSessions(tx, staffId);
    await clearLockEscalation(tx, staffId, actor.staffId);
    const removed = await deletePasskeys(tx, staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'staff.totp_reset', entityType: 'staff', entityId: staffId, after: { passkeysRemoved: removed } });
  });
}

/** Removes every fingerprint / Face ID device (e.g. a lost phone) and signs the person out everywhere. */
export async function resetStaffPasskeys(db: DbOrTx, actor: Actor, staffId: string): Promise<void> {
  if (actor.staffId === staffId) throw new ForbiddenError('Ask another admin to remove your fingerprint / Face ID devices.');
  assertCan(actor, 'admin.staff.manage');
  await db.transaction(async (tx) => {
    await assertStaffExists(tx, staffId);
    await assertMayManage(tx, actor, staffId);
    const removed = await deletePasskeys(tx, staffId);
    await revokeAllSessions(tx, staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, ip: actor.ip, action: 'staff.passkeys_reset', entityType: 'staff', entityId: staffId, after: { passkeysRemoved: removed } });
  });
}

/** Exposed so screens can show which roles need an MD. */
export const isPrivilegedRole = (r: Role) => PRIVILEGED_ROLES.has(r);

/** Stage 8: the Accounts Head is an Accounts person marked head of the department. */
export async function isAccountsHead(db: DbOrTx, staffId: string): Promise<boolean> {
  const rows = await db.execute(sql`SELECT s.is_department_head AS head FROM staff s JOIN staff_roles r ON r.staff_id = s.id AND r.role = 'ACCOUNTS' WHERE s.id = ${staffId}`);
  return (rows.rows[0] as { head?: boolean } | undefined)?.head === true;
}
