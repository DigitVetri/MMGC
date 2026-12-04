// Stage 9 · A on a real database: HR creates employees (running codes); identity numbers are encrypted, shown masked and
// revealed by HR only, with a reason, up to the daily limit; a bank account is checked by a second person; the MD links
// the login; a staff member's change waits for HR (not themselves); staff as borrowers follows the MD's rule.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, employeeSecrets, employees, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ConflictError, ForbiddenError, TwoPersonViolation, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import {
  createEmployee, decideProfileChange, employeeDetail, linkEmployeeLogin, myEmployeeRecord, requestProfileChange, revealEmployeeSecret, staffBorrowerCheck,
  storeEmployeeSecret, verifyEmployeeBank,
} from './index';

let t: TestDb;
let hr: TestStaff; let hr2: TestStaff; let md: TestStaff; let ops: TestStaff;
let branchId: string;

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [hr, hr2, md, ops] = await Promise.all([
    makeStaff(t.db, { roles: ['HR_ADMIN'], name: 'HR One' }), makeStaff(t.db, { roles: ['HR_ADMIN'], name: 'HR Two' }),
    makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ops One' }),
  ]);
}, 120_000);
afterAll(async () => { await t?.drop(); });

const base = { mobile: '9876543210', department: 'OPERATIONS', designation: 'Counter officer', joinDate: '2026-11-01' } as const;

describe('Stage 9 · A — employees', () => {
  let a: { employeeId: string; code: string };

  it('HR creates employees with running codes; others cannot', async () => {
    await expect(createEmployee(t.db, ops.actor, { ...base, fullName: 'Ravi K', branchId })).rejects.toBeInstanceOf(ForbiddenError);
    a = await createEmployee(t.db, hr.actor, { ...base, fullName: 'Ravi K', branchId });
    const b = await createEmployee(t.db, hr.actor, { ...base, fullName: 'Meena S', branchId, reportingHeadId: a.employeeId });
    expect([a.code, b.code]).toEqual(['EMP-0001', 'EMP-0002']);
    await expect(t.db.delete(employees).where(eq(employees.id, a.employeeId))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never deleted/) } });
  });

  it('vault: stored encrypted and shown as last 4; HR reveals with a reason, up to the daily limit; every reveal recorded', async () => {
    const { secretId } = await storeEmployeeSecret(t.db, hr.actor, { employeeId: a.employeeId, kind: 'PAN', value: 'abcpk1234f' });
    const [row] = await t.db.select().from(employeeSecrets).where(eq(employeeSecrets.id, secretId));
    expect(row!.ciphertext).not.toContain('ABCPK1234F');
    expect((await employeeDetail(t.db, md.actor, a.code)).secrets).toEqual([expect.objectContaining({ kind: 'PAN', last4: '234F' })]);
    await expect(revealEmployeeSecret(t.db, md.actor, { secretId, reason: 'Form 16' })).rejects.toBeInstanceOf(ForbiddenError);
    await updateSetting(t.db, md.actor, 'hr.revealLimit', { perDay: 2 });
    expect(await revealEmployeeSecret(t.db, hr.actor, { secretId, reason: 'Form 16 for the CA' })).toEqual({ value: 'ABCPK1234F' });
    await revealEmployeeSecret(t.db, hr.actor, { secretId, reason: 'PF filing' });
    await expect(revealEmployeeSecret(t.db, hr.actor, { secretId, reason: 'again' })).rejects.toBeInstanceOf(ConflictError);
    const logged = await t.db.select().from(auditLog).where(eq(auditLog.action, 'employee.secret_revealed'));
    expect(logged.map((l) => l.reason)).toEqual(['Form 16 for the CA', 'PF filing']);
    expect(JSON.stringify(logged.map((l) => [l.after, l.reason]))).not.toContain('ABCPK1234F');
  });

  it('a bank account is checked by a second person; a replaced one cannot be', async () => {
    const { secretId } = await storeEmployeeSecret(t.db, hr.actor, { employeeId: a.employeeId, kind: 'BANK_ACCOUNT', value: '1234 5678 9012', ifsc: 'sbin0001234' });
    await expect(verifyEmployeeBank(t.db, hr.actor, { secretId })).rejects.toBeInstanceOf(TwoPersonViolation);
    await verifyEmployeeBank(t.db, hr2.actor, { secretId });
    await expect(verifyEmployeeBank(t.db, md.actor, { secretId })).rejects.toThrow(/already checked/);
    const second = await storeEmployeeSecret(t.db, hr.actor, { employeeId: a.employeeId, kind: 'BANK_ACCOUNT', value: '99887766554433', ifsc: 'HDFC0000001' });
    await expect(verifyEmployeeBank(t.db, md.actor, { secretId })).rejects.toThrow(/replaced/);
    await verifyEmployeeBank(t.db, md.actor, { secretId: second.secretId });
    await expect(t.db.update(employeeSecrets).set({ last4: '0000' }).where(eq(employeeSecrets.id, secretId))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never changes/) } });
  });

  it('the MD links the login; the staff member asks for a change; HR (not themselves) decides', async () => {
    const staffer = await makeStaff(t.db, { roles: ['OPERATIONS'], name: 'Ravi K' });
    await expect(linkEmployeeLogin(t.db, hr.actor, { employeeId: a.employeeId, staffId: staffer.id })).rejects.toBeInstanceOf(ForbiddenError);
    await linkEmployeeLogin(t.db, md.actor, { employeeId: a.employeeId, staffId: staffer.id });
    expect((await myEmployeeRecord(t.db, staffer.actor))?.employee.code).toBe('EMP-0001');
    expect(await myEmployeeRecord(t.db, ops.actor)).toBeNull();
    const { requestId } = await requestProfileChange(t.db, staffer.actor, { field: 'emergencyContactPhone', newValue: '9123456780' });
    await expect(requestProfileChange(t.db, staffer.actor, { field: 'emergencyContactPhone', newValue: '9000000000' })).rejects.toThrow(/already asked/);
    await expect(decideProfileChange(t.db, hr.actor, { requestId, approve: false })).rejects.toThrow(/Say why/);
    await decideProfileChange(t.db, hr.actor, { requestId, approve: true });
    const [e] = await t.db.select().from(employees).where(eq(employees.id, a.employeeId));
    expect(e!.emergencyContactPhone).toBe('9123456780');
    // An HR person asking for their own change cannot approve it.
    const self = await createEmployee(t.db, hr.actor, { ...base, fullName: 'HR Two', branchId });
    await linkEmployeeLogin(t.db, md.actor, { employeeId: self.employeeId, staffId: hr2.id });
    const own = await requestProfileChange(t.db, hr2.actor, { field: 'mobile', newValue: '9555555555' });
    await expect(decideProfileChange(t.db, hr2.actor, { requestId: own.requestId, approve: true })).rejects.toBeInstanceOf(TwoPersonViolation);
  });

  it('staff as borrowers: unset → refused; REFUSE; OTHERS_HANDLE names the login; strangers pass', async () => {
    expect(await staffBorrowerCheck(t.db, { pan: 'ZZZZZ9999Z' })).toBeNull();
    await expect(staffBorrowerCheck(t.db, { pan: 'ABCPK1234F' })).rejects.toThrow(/An MD must decide/);
    await updateSetting(t.db, md.actor, 'staff.asBorrowers', { mode: 'REFUSE' });
    await expect(staffBorrowerCheck(t.db, { pan: 'abcpk1234f' })).rejects.toThrow(/EMP-0001/);
    await updateSetting(t.db, md.actor, 'staff.asBorrowers', { mode: 'OTHERS_HANDLE' });
    expect(await staffBorrowerCheck(t.db, { pan: 'ABCPK1234F' })).toMatchObject({ employeeCode: 'EMP-0001', mode: 'OTHERS_HANDLE', staffId: expect.any(String) });
  });
});
