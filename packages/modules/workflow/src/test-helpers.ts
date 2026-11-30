// Test-only fixtures for the workflow tests (not exported from the package).
import { randomUUID } from 'node:crypto';
import { appraisals, customers, desc, eq, settings, staff, type Db } from '@mmgc/db';
import type { Role } from '@mmgc/domain';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';

let cidNo = 0;

export async function makeCustomer(db: Db, branchCode = 'HO'): Promise<{ id: string; cid: string; branchId: string }> {
  const branch = await seedBranch(db, branchCode);
  const cid = `CID${String(++cidNo).padStart(4, '0')}${Math.floor(Math.random() * 1e6)}`;
  const [c] = await db.insert(customers).values({ cid, branchId: branch.id, fullName: `Kumar ${cidNo}`, nameNormalised: `kumar ${cidNo}` }).returning();
  return { id: c!.id, cid, branchId: branch.id };
}

/** A completed appraisal (optionally already USED, as the journey marks it just before raising). */
export async function makeAppraisal(db: Db, customer: { id: string; branchId: string }, appraiserStaffId: string, status: 'COMPLETED' | 'USED' = 'USED') {
  const [a] = await db.insert(appraisals).values({ customerId: customer.id, branchId: customer.branchId, appraiserStaffId }).returning();
  await db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 10_000, metalValuePaise: 1n,
  }).where(eq(appraisals.id, a!.id));
  if (status === 'USED') await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  return a!.id;
}

export const goldLoanData = (appraisalId: string, amountPaise: string) => ({
  appraisalId, concernId: randomUUID(), schemeId: randomUUID(), schemeVersion: 1, schemeChoiceReason: null, amountPaise,
  eligiblePaise: amountPaise, checklist: [],
});

export const goldLoanInput = (customerId: string, appraisalId: string, amountPaise: string) => ({
  type: 'GOLD_LOAN' as const, customerId, amountPaise, appraisalId, data: goldLoanData(appraisalId, amountPaise),
});

/** Staff in another branch (B2). */
export async function makeStaffIn(db: Db, branchCode: string, roles: Role[], name?: string): Promise<TestStaff> {
  const s = await makeStaff(db, { roles, name });
  const branch = await seedBranch(db, branchCode);
  await db.update(staff).set({ branchId: branch.id }).where(eq(staff.id, s.id));
  return { ...s, actor: { ...s.actor, branchId: branch.id } };
}

/**
 * approval.limits is required with no default (an MD sets it): test worlds set it explicitly. ₹2,00,000 here is a test
 * value only, not an MMGC rule. Saves a new version (settings are append-only).
 */
export async function setApprovalLimit(db: Db, mdStaffId: string, ohMaxPaise = '20000000'): Promise<void> {
  const [cur] = await db.select({ version: settings.version }).from(settings).where(eq(settings.key, 'approval.limits')).orderBy(desc(settings.version)).limit(1);
  await db.insert(settings).values({ key: 'approval.limits', version: (cur?.version ?? 0) + 1, value: { ohMaxPaise }, createdBy: mdStaffId });
}
