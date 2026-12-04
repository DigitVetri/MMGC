// Stage 9 · A — employee records (PDF §14 "Employee records … all masked and access-controlled"; §17 every reveal recorded).
//   create     → HR; running code EMP-0001 (DV 9.011); never deleted; status forward only (DB).
//   vault      → PAN, Aadhaar, bank account (+ IFSC), UAN, ESI IP encrypted with the Stage 2 helpers; lists show the last 4;
//                HR reveals with a reason, at most hr.revealLimit a day (DV 9.022); a bank account is checked by a second
//                person (MD or another HR) before salary goes to it.
//   self-service → a staff member asks to change their mobile, address or emergency contact; HR (not the requester) decides.
//   login      → the MD links an employee to a login created in Admin → Users (PO 2 Dec).
//   staff as borrowers → staffBorrowerCheck matches a borrower's PAN / Aadhaar against employees (staff.asBorrowers).
import { z } from 'zod';
import { and, employeeChangeRequests, employeeSecrets, employees, eq, isNull, sql, staff, type DbOrTx } from '@mmgc/db';
import {
  DEPARTMENTS, EMPLOYEE_SECRET_KINDS, SELF_SERVICE_FIELDS, formatEmployeeCode, isValidAadhaar, isValidBankAccount, isValidIfsc, isValidPan, normaliseAadhaar,
  normaliseIfsc, normalisePan, todayIST, type EmployeeSecretKind, type SelfServiceField,
} from '@mmgc/domain';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, completeActionItemsByDedupeKey, createActionItem,
  decryptSecret, encryptSecret, getSetting, lookupHash, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';

const MOBILE = /^[6-9]\d{9}$/;
export const employeeVaultAad = (employeeId: string, kind: EmployeeSecretKind) => `employee:${employeeId}:${kind}`;

/** hr.employees.manage — a new employee record (no login yet). */
export async function createEmployee(db: DbOrTx, actor: Actor, input: {
  fullName: string; mobile: string; branchId: string; department: string; designation: string; reportingHeadId?: string | null; joinDate: string;
}): Promise<{ employeeId: string; code: string }> {
  assertCan(actor, 'hr.employees.manage');
  const v = parseInput(z.object({
    fullName: z.string().trim().min(2).max(120), mobile: z.string().trim().regex(MOBILE, 'Enter a 10-digit mobile number.'), branchId: z.string().uuid(),
    department: z.enum(DEPARTMENTS), designation: z.string().trim().min(2).max(80), reportingHeadId: z.string().uuid().nullish(),
    joinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }), input);
  return db.transaction(async (tx) => {
    if (v.reportingHeadId) {
      const [h] = await tx.select({ status: employees.status }).from(employees).where(eq(employees.id, v.reportingHeadId));
      if (!h || h.status === 'EXITED') throw new ValidationError('Choose a reporting head who is still employed.');
    }
    const [{ n }] = (await tx.execute(sql`SELECT nextval('employee_code_seq')::int AS n`)).rows as [{ n: number }];
    const code = formatEmployeeCode(n);
    const [e] = await tx.insert(employees).values({
      code, fullName: v.fullName, mobile: v.mobile, branchId: v.branchId, department: v.department, designation: v.designation,
      reportingHeadId: v.reportingHeadId ?? null, joinDate: v.joinDate, createdBy: actor.staffId,
    }).returning({ id: employees.id });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'employee.created', entityType: 'employee', entityId: e!.id, after: { code, department: v.department, designation: v.designation, branchId: v.branchId }, ip: actor.ip });
    return { employeeId: e!.id, code };
  });
}

function canonical(kind: EmployeeSecretKind, raw: string): string {
  const s = raw.replace(/[\s-]+/g, '');
  switch (kind) {
    case 'PAN': if (!isValidPan(s)) throw new ValidationError('Enter a valid PAN like ABCPE1234F.'); return normalisePan(s);
    case 'AADHAAR': if (!isValidAadhaar(s)) throw new ValidationError('Enter a valid 12-digit Aadhaar number.'); return normaliseAadhaar(s);
    case 'BANK_ACCOUNT': if (!isValidBankAccount(s)) throw new ValidationError('Enter a bank account number of 9 to 18 digits.'); return s;
    case 'UAN': if (!/^\d{12}$/.test(s)) throw new ValidationError('Enter the 12-digit UAN.'); return s;
    case 'ESI_IP': if (!/^\d{10}$/.test(s)) throw new ValidationError('Enter the 10-digit ESI IP number.'); return s;
  }
}

/** hr.employees.manage — store (or replace) an identity number; a bank account then waits for a second person's check. */
export async function storeEmployeeSecret(db: DbOrTx, actor: Actor, input: { employeeId: string; kind: EmployeeSecretKind; value: string; ifsc?: string | null }) {
  assertCan(actor, 'hr.employees.manage');
  const v = parseInput(z.object({ employeeId: z.string().uuid(), kind: z.enum(EMPLOYEE_SECRET_KINDS), value: z.string().min(1).max(40), ifsc: z.string().max(20).nullish() }), input);
  const value = canonical(v.kind, v.value);
  let ifsc: string | null = null;
  if (v.kind === 'BANK_ACCOUNT') {
    if (!v.ifsc || !isValidIfsc(v.ifsc)) throw new ValidationError('Enter a valid IFSC like SBIN0001234.');
    ifsc = normaliseIfsc(v.ifsc);
  }
  return db.transaction(async (tx) => {
    const [e] = await tx.select({ id: employees.id, branchId: employees.branchId, code: employees.code, status: employees.status }).from(employees).where(eq(employees.id, v.employeeId)).for('update');
    if (!e) throw new NotFoundError('This employee was not found.');
    if (e.status === 'EXITED') throw new ConflictError('This employee has left; their record is read-only.');
    await tx.update(employeeSecrets).set({ supersededAt: new Date() }).where(and(eq(employeeSecrets.employeeId, e.id), eq(employeeSecrets.kind, v.kind), isNull(employeeSecrets.supersededAt)));
    const [row] = await tx.insert(employeeSecrets).values({
      employeeId: e.id, kind: v.kind, ciphertext: encryptSecret(value, employeeVaultAad(e.id, v.kind)), last4: value.slice(-4),
      lookupHash: v.kind === 'PAN' || v.kind === 'AADHAAR' || v.kind === 'BANK_ACCOUNT' ? lookupHash(v.kind, value) : null, ifsc, addedBy: actor.staffId,
    }).returning({ id: employeeSecrets.id });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'employee.secret_stored', entityType: 'employee', entityId: e.id, after: { kind: v.kind, last4: value.slice(-4) }, ip: actor.ip });
    if (v.kind === 'BANK_ACCOUNT') {
      await createActionItem(tx, {
        kind: 'hr.bankToVerify', assigneeRole: 'HR_ADMIN', branchId: e.branchId, entityType: 'employee_secret', entityId: row!.id, href: `/hr/employees/${e.code}`,
        params: { code: e.code }, dedupeKey: `hr.bankToVerify:${row!.id}`,
      });
    }
    return { secretId: row!.id };
  });
}

/** hr.secrets.verify — a second person checks the bank account against the passbook / cheque. */
export async function verifyEmployeeBank(db: DbOrTx, actor: Actor, input: { secretId: string }) {
  assertCan(actor, 'hr.secrets.verify');
  const { secretId } = parseInput(z.object({ secretId: z.string().uuid() }), input);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(employeeSecrets).where(eq(employeeSecrets.id, secretId)).for('update');
    if (!s || s.kind !== 'BANK_ACCOUNT') throw new NotFoundError('This bank account was not found.');
    if (s.supersededAt) throw new ConflictError('This bank account has been replaced.');
    if (s.verifiedBy) throw new ConflictError('This bank account is already checked.');
    assertDifferentPeople(s.addedBy, actor.staffId, 'add and check the same bank account');
    await tx.update(employeeSecrets).set({ verifiedBy: actor.staffId, verifiedAt: new Date() }).where(eq(employeeSecrets.id, s.id));
    await completeActionItemsByDedupeKey(tx, `hr.bankToVerify:${s.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'employee.bank_verified', entityType: 'employee', entityId: s.employeeId, after: { last4: s.last4 }, ip: actor.ip });
  });
}

/** hr.secrets.reveal — the full number, with a reason; at most hr.revealLimit a day per person; every reveal recorded. */
export async function revealEmployeeSecret(db: DbOrTx, actor: Actor, input: { secretId: string; reason: string }): Promise<{ value: string }> {
  assertCan(actor, 'hr.secrets.reveal');
  const v = parseInput(z.object({ secretId: z.string().uuid(), reason: z.string().trim().min(3).max(300) }), input);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hr.reveal:${actor.staffId}`}))`);
    const { perDay } = (await getSetting(tx, 'hr.revealLimit'))!;
    const since = new Date(`${todayIST()}T00:00:00+05:30`);
    const [{ n }] = (await tx.execute(sql`SELECT count(*)::int AS n FROM audit_log WHERE actor_staff_id = ${actor.staffId} AND action = 'employee.secret_revealed' AND at >= ${since}`)).rows as [{ n: number }];
    if (n >= perDay) throw new ConflictError(`You have reached today's limit of ${perDay} reveals. The limit resets tomorrow.`);
    const [s] = await tx.select().from(employeeSecrets).where(eq(employeeSecrets.id, v.secretId));
    if (!s) throw new NotFoundError('This number was not found.');
    const value = decryptSecret(s.ciphertext, employeeVaultAad(s.employeeId, s.kind as EmployeeSecretKind));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'employee.secret_revealed', entityType: 'employee', entityId: s.employeeId, after: { kind: s.kind, last4: s.last4 }, reason: v.reason, ip: actor.ip });
    return { value };
  });
}

/** hr.employees.linkLogin — the MD links the login (created in Admin → Users) to the employee. One each way. */
export async function linkEmployeeLogin(db: DbOrTx, actor: Actor, input: { employeeId: string; staffId: string }) {
  assertCan(actor, 'hr.employees.linkLogin');
  const v = parseInput(z.object({ employeeId: z.string().uuid(), staffId: z.string().uuid() }), input);
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(employees).where(eq(employees.id, v.employeeId)).for('update');
    if (!e) throw new NotFoundError('This employee was not found.');
    if (e.staffId) throw new ConflictError('This employee already has a login.');
    const [s] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, v.staffId));
    if (!s) throw new NotFoundError('This login was not found.');
    const [taken] = await tx.select({ code: employees.code }).from(employees).where(eq(employees.staffId, v.staffId));
    if (taken) throw new ConflictError(`This login already belongs to ${taken.code}.`);
    await tx.update(employees).set({ staffId: v.staffId, version: sql`${employees.version} + 1` }).where(eq(employees.id, e.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'employee.login_linked', entityType: 'employee', entityId: e.id, after: { staffId: v.staffId }, ip: actor.ip });
  });
}

async function employeeOf(db: DbOrTx, actor: Actor) {
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e) throw new NotFoundError('Your login is not linked to an employee record yet; ask HR.');
  return e;
}

/** Any staff member with a linked record — ask HR to change their mobile, address or emergency contact. */
export async function requestProfileChange(db: DbOrTx, actor: Actor, input: { field: SelfServiceField; newValue: string }) {
  const v = parseInput(z.object({ field: z.enum(SELF_SERVICE_FIELDS), newValue: z.string().trim().min(2).max(300) }), input);
  if ((v.field === 'mobile' || v.field === 'emergencyContactPhone') && !MOBILE.test(v.newValue)) throw new ValidationError('Enter a 10-digit mobile number.');
  const e = await employeeOf(db, actor);
  return db.transaction(async (tx) => {
    const [r] = await tx.insert(employeeChangeRequests).values({ employeeId: e.id, field: v.field, newValue: v.newValue, requestedBy: actor.staffId }).onConflictDoNothing().returning({ id: employeeChangeRequests.id });
    if (!r) throw new ConflictError('You already asked to change this; HR will decide it first.');
    await createActionItem(tx, {
      kind: 'hr.changeToApprove', assigneeRole: 'HR_ADMIN', branchId: e.branchId, entityType: 'employee_change_request', entityId: r.id, href: '/hr/employees',
      params: { code: e.code, name: e.fullName }, dedupeKey: `hr.changeToApprove:${r.id}`,
    });
    return { requestId: r.id };
  });
}

const COLUMN: Record<SelfServiceField, 'mobile' | 'presentAddress' | 'emergencyContactName' | 'emergencyContactPhone'> = {
  mobile: 'mobile', presentAddress: 'presentAddress', emergencyContactName: 'emergencyContactName', emergencyContactPhone: 'emergencyContactPhone',
};

/** hr.employees.manage — HR (not the requester) approves or rejects a self-service change. */
export async function decideProfileChange(db: DbOrTx, actor: Actor, input: { requestId: string; approve: boolean; reason?: string | null }) {
  assertCan(actor, 'hr.employees.manage');
  const v = parseInput(z.object({ requestId: z.string().uuid(), approve: z.boolean(), reason: z.string().trim().max(300).nullish() }), input);
  if (!v.approve && (v.reason ?? '').length < 3) throw new ValidationError('Say why the change is rejected.');
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(employeeChangeRequests).where(eq(employeeChangeRequests.id, v.requestId)).for('update');
    if (!r) throw new NotFoundError('This request was not found.');
    if (r.status !== 'PENDING') throw new ConflictError('This request is already decided.');
    assertDifferentPeople(r.requestedBy, actor.staffId, 'ask for and approve your own change');
    await tx.update(employeeChangeRequests).set({ status: v.approve ? 'APPROVED' : 'REJECTED', decidedBy: actor.staffId, decidedAt: new Date(), reason: v.reason || null }).where(eq(employeeChangeRequests.id, r.id));
    if (v.approve) {
      await tx.update(employees).set({ [COLUMN[r.field as SelfServiceField]]: r.newValue, version: sql`${employees.version} + 1` }).where(eq(employees.id, r.employeeId));
    }
    await completeActionItemsByDedupeKey(tx, `hr.changeToApprove:${r.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: v.approve ? 'employee.change_approved' : 'employee.change_rejected', entityType: 'employee', entityId: r.employeeId, after: { field: r.field }, ip: actor.ip });
  });
}

export interface EmployeeRow { id: string; code: string; full_name: string; designation: string; department: string; branch: string; status: string; join_date: string; login: string | null }

/** hr.employees.view — everyone, newest first (no identity numbers). */
export async function listEmployees(db: DbOrTx, actor: Actor): Promise<EmployeeRow[]> {
  assertCan(actor, 'hr.employees.view');
  return (await db.execute(sql`SELECT e.id, e.code, e.full_name, e.designation, e.department, b.name AS branch, e.status, e.join_date::text, s.name AS login
    FROM employees e JOIN branches b ON b.id = e.branch_id LEFT JOIN staff s ON s.id = e.staff_id ORDER BY e.code DESC LIMIT 1000`)).rows as unknown as EmployeeRow[];
}

/** hr.employees.view — one employee, identity numbers masked (kind, last 4, checked or not). */
export async function employeeDetail(db: DbOrTx, actor: Actor, code: string) {
  assertCan(actor, 'hr.employees.view');
  const [e] = (await db.execute(sql`SELECT e.*, e.join_date::text AS join_date, b.name AS branch, s.name AS login, h.full_name AS head
    FROM employees e JOIN branches b ON b.id = e.branch_id LEFT JOIN staff s ON s.id = e.staff_id LEFT JOIN employees h ON h.id = e.reporting_head_id
    WHERE e.code = ${code}`)).rows as Record<string, string | null>[];
  if (!e) throw new NotFoundError('This employee was not found.');
  const secrets = (await db.execute(sql`SELECT x.id, x.kind, x.last4, x.ifsc, x.added_by, a.name AS added, v.name AS verified, x.created_at
    FROM employee_secrets x JOIN staff a ON a.id = x.added_by LEFT JOIN staff v ON v.id = x.verified_by
    WHERE x.employee_id = ${e.id} AND x.superseded_at IS NULL ORDER BY x.kind`)).rows as { id: string; kind: EmployeeSecretKind; last4: string; ifsc: string | null; added_by: string; added: string; verified: string | null }[];
  return { employee: e, secrets };
}

/** hr.employees.manage — pending self-service changes. */
export async function pendingProfileChanges(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'hr.employees.manage');
  return (await db.execute(sql`SELECT r.id, r.field, r.new_value, r.requested_by, e.code, e.full_name, r.created_at
    FROM employee_change_requests r JOIN employees e ON e.id = r.employee_id WHERE r.status = 'PENDING' ORDER BY r.created_at`)).rows as {
    id: string; field: SelfServiceField; new_value: string; requested_by: string; code: string; full_name: string;
  }[];
}

/** The signed-in person's own record (no identity numbers) and their open requests; null when no record is linked. */
export async function myEmployeeRecord(db: DbOrTx, actor: Actor) {
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e) return null;
  const pending = await db.select().from(employeeChangeRequests).where(and(eq(employeeChangeRequests.employeeId, e.id), eq(employeeChangeRequests.status, 'PENDING')));
  return { employee: e, pending };
}

/**
 * Staff as borrowers (staff.asBorrowers). Before a loan request: is the borrower (by PAN or Aadhaar) a current employee?
 * REFUSE → refused; OTHERS_HANDLE → that staff member may not handle it (their login is returned); STAFF_TERMS → allowed,
 * flagged. A match while the setting is unset is refused with the setting's message. Relatives are not matched yet.
 */
export async function staffBorrowerCheck(db: DbOrTx, input: { pan?: string | null; aadhaar?: string | null }): Promise<null | { employeeCode: string; staffId: string | null; mode: 'OTHERS_HANDLE' | 'STAFF_TERMS' }> {
  const hashes = [
    input.pan && isValidPan(input.pan) ? lookupHash('PAN', normalisePan(input.pan)) : null,
    input.aadhaar && isValidAadhaar(input.aadhaar) ? lookupHash('AADHAAR', normaliseAadhaar(input.aadhaar)) : null,
  ].filter((h): h is string => !!h);
  if (!hashes.length) return null;
  const [m] = (await db.execute(sql`SELECT e.code, e.staff_id FROM employee_secrets x JOIN employees e ON e.id = x.employee_id
    WHERE x.superseded_at IS NULL AND x.lookup_hash IN (${sql.join(hashes.map((h) => sql`${h}`), sql`, `)}) AND e.status <> 'EXITED' LIMIT 1`)).rows as { code: string; staff_id: string | null }[];
  if (!m) return null;
  const rule = await getSetting(db, 'staff.asBorrowers');
  if (!rule) throw new ValidationError('An MD must decide whether staff (and their relatives) may borrow, in Settings.');
  if (rule.mode === 'REFUSE') throw new ForbiddenError(`This borrower is a staff member (${m.code}); MMGC does not lend to staff.`);
  return { employeeCode: m.code, staffId: m.staff_id, mode: rule.mode };
}
