// Stage 7 · A on a real database: an IPM member from proposal to ACTIVE through an IPM_MEMBER_CHANGE (a request about
// the member, not a customer), limits only through an approved change or an immediate cut, stop; their bank account
// (two people, IPM ledger account); institutions approved by an MD for an allowed kind only; branches with their
// INSTITUTION custody location; versioned rate cards decided once; the DB guards behind each.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, eq, ipmMembers, ledgerAccounts, requests, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import type { RateCardTerms } from '@mmgc/domain';
import { ForbiddenError, TwoPersonViolation, updateSetting, ValidationError } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { decideStep, getRequest, listRequests } from '@mmgc/workflow';
import {
  addInstitutionBranch, addIpmMemberAccount, applyIpmMemberChange, approveInstitution, createIpmMember, cutIpmMemberLimits, decideRateCard,
  flagInstitution, getInstitution, getIpmMember, listInstitutions, proposeInstitution, proposeRateCard, raiseIpmMemberChange, rateCardInForce,
  setIpmMemberFiles, stopInstitution, stopIpmMember, verifyIpmMemberAccount, verifyIpmMemberKyc,
} from './index';

let t: TestDb;
let banker: TestStaff; let compliance: TestStaff; let acc: TestStaff; let oh: TestStaff; let md: TestStaff; let md2: TestStaff;
let branchId: string;
let memberId: string;

const key = (id: string, ext = 'pdf') => `ipm-members/${id}/${randomUUID()}.${ext}`;
const items = async (kind: string) => (await t.db.select().from(actionItems).where(eq(actionItems.kind, kind))).filter((i) => !i.doneAt);
const dbError = (re: RegExp) => ({ cause: { message: expect.stringMatching(re) } });
const fee = { type: 'MONTHLY_FIXED' as const, amountPaise: '200000', tds: null };
const approveAll = async (requestId: string) => {
  for (let i = 0; i < 3; i++) {
    const r = await getRequest(t.db, md.actor, requestId);
    if (r.status !== 'PENDING') return r;
    const who = r.assigneeRole === 'OH' ? oh : r.currentStep === 'SECOND_MD_APPROVAL' ? md2 : md;
    await decideStep(t.db, who.actor, { requestId, expectedVersion: r.version, decision: 'APPROVE' });
  }
  return getRequest(t.db, md.actor, requestId);
};

const terms: RateCardTerms = {
  valuation: { method: 'PER_GRAM_BY_PURITY', perGramPaise: { '916': '520000', '750': '420000' } },
  minPerPledgePaise: '1000000', maxPerPledgePaise: '50000000', perPersonCapPaise: '200000000', tenuresDays: [90, 180, 365],
  interest: { method: 'SIMPLE_DAILY_365', rateBpsPerYear: 900, minimumDays: 7 }, penalRateBpsPerYear: 200, otherChargesPaise: '50000',
  partRelease: true, earlyReleaseChargeBps: 0, latestPledgeTime: '15:30', latestReleaseTime: '15:00', refusedJewels: ['Stone-studded'],
  marginRule: { maxLoanToValueBps: 7500, topUpDays: 7, ifNotMet: 'AUCTION_NOTICE', note: null },
};

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [banker, compliance, acc, oh, md, md2] = await Promise.all([
    makeStaff(t.db, { roles: ['BANKER'], name: 'Banker One' }), makeStaff(t.db, { roles: ['COMPLIANCE'], name: 'Compliance One' }),
    makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One' }),
    makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['MD'], name: 'MD Two' }),
  ]);
});
afterAll(async () => { await t.drop(); });

describe('IPM members (spec §2.1)', () => {
  it('the Banker enters a member: PROPOSED, IPM0001, no limits; the DB refuses limits on a new member', async () => {
    await expect(createIpmMember(t.db, oh.actor, { fullName: 'Meena Raj', phone: '9876500001', branchId })).rejects.toBeInstanceOf(ForbiddenError);
    const r = await createIpmMember(t.db, banker.actor, { fullName: 'Meena Raj', phone: '9876500001', branchId, standInName: 'Raj Kumar', standInPhone: '9876500002' });
    memberId = r.memberId;
    expect(r.ref).toBe('IPM0001');
    const [m] = await t.db.select().from(ipmMembers).where(eq(ipmMembers.id, memberId));
    expect(m).toMatchObject({ status: 'PROPOSED', outstandingCapPaise: null, fee: null });
    await expect(t.db.execute(sql`INSERT INTO ipm_members (ref, full_name, phone, branch_id, created_by, status, outstanding_cap_paise, per_institution_cap_paise)
      VALUES ('IPM9999', 'X Y', '9876500003', ${branchId}, ${banker.id}, 'PROPOSED', 100, 100)`)).rejects.toMatchObject(dbError(/starts PROPOSED/));
  });

  it('a change needs the KYC verified by Compliance (not the Banker); the yearly check is set', async () => {
    await expect(raiseIpmMemberChange(t.db, banker.actor, { memberId, limits: { outstandingCapPaise: '1000000000', perInstitutionCapPaise: '500000000' }, fee, reason: 'New member' }))
      .rejects.toThrow(/verify this member's KYC/);
    await expect(verifyIpmMemberKyc(t.db, compliance.actor, { memberId })).rejects.toThrow(/Upload the member's KYC/);
    await expect(setIpmMemberFiles(t.db, banker.actor, { memberId, kycFileKeys: [key(randomUUID())], agreementFileKey: null })).rejects.toThrow(/does not belong/);
    await setIpmMemberFiles(t.db, banker.actor, { memberId, kycFileKeys: [key(memberId, 'jpg'), key(memberId)], agreementFileKey: key(memberId) });
    expect(await items('funding.ipmKycToVerify')).toHaveLength(1);
    await expect(verifyIpmMemberKyc(t.db, banker.actor, { memberId })).rejects.toBeInstanceOf(ForbiddenError);
    const v = await verifyIpmMemberKyc(t.db, compliance.actor, { memberId });
    expect(v.reviewDueOn > new Date().toISOString().slice(0, 10)).toBe(true);
    expect(await items('funding.ipmKycToVerify')).toHaveLength(0);
  });

  it('the ADD request waits for the setting; ₹1 crore total > one MD\'s ₹50 lakh → both MDs; applied → ACTIVE with exactly those terms', async () => {
    const limits = { outstandingCapPaise: '1000000000', perInstitutionCapPaise: '500000000' };
    await expect(raiseIpmMemberChange(t.db, banker.actor, { memberId, limits, fee, reason: 'New member' })).rejects.toThrow(/IPM member|ipm.approvals|Settings/);
    await updateSetting(t.db, md.actor, 'ipm.approvals', { ohMaxPaise: '100000000', oneMdMaxPaise: '500000000', cutLimit: 'IMMEDIATE_BY_OH_OR_MD' });
    const { requestId, ref } = await raiseIpmMemberChange(t.db, banker.actor, { memberId, limits, fee, reason: 'New member' });
    const [row] = await t.db.select().from(requests).where(eq(requests.id, requestId));
    expect(row).toMatchObject({ customerId: null, subjectType: 'IPM_MEMBER', subjectId: memberId, amountPaise: 1_000_000_000n, currentStep: 'MD_APPROVAL' });
    const list = await listRequests(t.db, md.actor, { type: 'IPM_MEMBER_CHANGE' });
    expect(list.rows.map((r) => [r.ref, r.customerName, r.subjectType])).toEqual([[ref, 'Meena Raj', 'IPM_MEMBER']]);
    await expect(raiseIpmMemberChange(t.db, banker.actor, { memberId, limits, fee, reason: 'Again' })).rejects.toThrow(/still open/);
    await expect(applyIpmMemberChange(t.db, banker.actor, { requestId })).rejects.toThrow(/not approved/);
    const done = await approveAll(requestId);
    expect(done.status).toBe('COMPLETED');
    await applyIpmMemberChange(t.db, banker.actor, { requestId });
    const [m] = await t.db.select().from(ipmMembers).where(eq(ipmMembers.id, memberId));
    expect(m).toMatchObject({ status: 'ACTIVE', outstandingCapPaise: 1_000_000_000n, perInstitutionCapPaise: 500_000_000n, fee, lastChangeRequestId: requestId });
    await expect(applyIpmMemberChange(t.db, banker.actor, { requestId })).rejects.toThrow(/already applied/);
  });

  it('the DB: limits are raised and the fee changed only through an approved change; a request about the member stays about them', async () => {
    await expect(t.db.execute(sql`UPDATE ipm_members SET outstanding_cap_paise = 2000000000 WHERE id = ${memberId}`)).rejects.toMatchObject(dbError(/only through an approved change/));
    await expect(t.db.execute(sql`UPDATE ipm_members SET fee = '{"type":"NONE"}' WHERE id = ${memberId}`)).rejects.toMatchObject(dbError(/only through an approved change/));
    await expect(t.db.execute(sql`DELETE FROM ipm_members WHERE id = ${memberId}`)).rejects.toMatchObject(dbError(/never deleted/));
    await expect(t.db.execute(sql`UPDATE requests SET subject_id = gen_random_uuid() WHERE type = 'IPM_MEMBER_CHANGE'`)).rejects.toMatchObject(dbError(/never changes/));
  });

  it('a cut: at once by the OH (setting IMMEDIATE); not higher; with SAME_AS_RAISE it is refused (raise a change)', async () => {
    await expect(cutIpmMemberLimits(t.db, oh.actor, { memberId, limits: { outstandingCapPaise: '2000000000', perInstitutionCapPaise: '500000000' }, reason: 'Cut' }))
      .rejects.toThrow(/same or lower/);
    await cutIpmMemberLimits(t.db, oh.actor, { memberId, limits: { outstandingCapPaise: '800000000', perInstitutionCapPaise: '400000000' }, reason: 'Exposure too high' });
    expect((await getIpmMember(t.db, md.actor, memberId)).outstandingCapPaise).toBe(800_000_000n);
    await updateSetting(t.db, md.actor, 'ipm.approvals', { ohMaxPaise: '100000000', oneMdMaxPaise: '500000000', cutLimit: 'SAME_AS_RAISE' });
    await expect(cutIpmMemberLimits(t.db, oh.actor, { memberId, limits: { outstandingCapPaise: '700000000', perInstitutionCapPaise: '400000000' }, reason: 'Cut' }))
      .rejects.toThrow(/same approval as a raise/);
  });

  it('stop at once (OH); a CHANGE approved and applied restarts the member', async () => {
    await stopIpmMember(t.db, oh.actor, { memberId, reason: 'KYC doubt' });
    expect((await getIpmMember(t.db, banker.actor, memberId)).status).toBe('STOPPED');
    const { requestId } = await raiseIpmMemberChange(t.db, banker.actor, { memberId, limits: { outstandingCapPaise: '50000000', perInstitutionCapPaise: '50000000' }, fee: { type: 'NONE' }, reason: 'Cleared' });
    const [row] = await t.db.select().from(requests).where(eq(requests.id, requestId));
    expect(row!.currentStep).toBe('OH_APPROVAL'); // ₹5 lakh ≤ the OH's ₹10 lakh
    await approveAll(requestId);
    await applyIpmMemberChange(t.db, banker.actor, { requestId });
    expect(await getIpmMember(t.db, banker.actor, memberId)).toMatchObject({ status: 'ACTIVE', outstandingCapPaise: 50_000_000n, fee: { type: 'NONE' } });
  });

  it('a bank account: added by the Banker, verified by Accounts (not the Banker) → its IPM ledger account', async () => {
    const { accountId } = await addIpmMemberAccount(t.db, banker.actor, {
      memberId, holderName: 'Meena Raj', accountNumber: '123456789012', ifsc: 'sbin0001234', bankName: 'SBI', proofFileKey: key(memberId, 'jpg'),
    });
    expect(await items('funding.ipmAccountToVerify')).toHaveLength(1);
    await expect(verifyIpmMemberAccount(t.db, banker.actor, { accountId })).rejects.toBeInstanceOf(ForbiddenError);
    const v = await verifyIpmMemberAccount(t.db, acc.actor, { accountId });
    const [l] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, v.ledgerAccountId));
    expect(l).toMatchObject({ kind: 'IPM', type: 'ASSET', bankAccountLast4: '9012' });
    const d = await getIpmMember(t.db, md.actor, memberId);
    expect(d.accounts).toEqual([expect.objectContaining({ masked: '•••• 9012', verified: true, retired: false })]);
    await expect(t.db.execute(sql`UPDATE ipm_member_accounts SET last4 = '0000' WHERE id = ${accountId}`)).rejects.toMatchObject(dbError(/only the verification and the retirement/));
    await expect(addIpmMemberAccount(t.db, banker.actor, {
      memberId, holderName: 'Meena Raj', accountNumber: '1234 5678 9012', ifsc: 'SBIN0001234', bankName: 'SBI', proofFileKey: key(memberId, 'jpg'),
    })).rejects.toThrow(/already recorded/);
  });
});

describe('institutions and rate cards (spec §2.2)', () => {
  let institutionId: string;
  let ibId: string;

  it('proposed by the Banker; an MD approves only once pledging is allowed for that kind; never the proposer', async () => {
    ({ institutionId } = await proposeInstitution(t.db, banker.actor, { type: 'NBFC', name: 'Shree Gold Finance', registrationNo: 'N-07.00123' }));
    expect(await items('funding.institutionToApprove')).toHaveLength(1);
    await expect(approveInstitution(t.db, md.actor, { institutionId })).rejects.toThrow(/Pledging|pledged|Settings/i);
    await updateSetting(t.db, md.actor, 'pledging.enabled', { enabled: true, allowedInstitutionTypes: ['BANK'], advisorNote: 'Advisor letter 2 Dec' });
    await expect(approveInstitution(t.db, md.actor, { institutionId })).rejects.toThrow(/not allowed in Settings/);
    await updateSetting(t.db, md.actor, 'pledging.enabled', { enabled: true, allowedInstitutionTypes: ['BANK', 'NBFC'], advisorNote: 'Advisor letter 2 Dec' });
    await approveInstitution(t.db, md.actor, { institutionId });
    expect(await items('funding.institutionToApprove')).toHaveLength(0);
    await flagInstitution(t.db, md.actor, { institutionId, flag: 'PREFERRED', reason: 'Lowest rate' });
    expect((await listInstitutions(t.db, banker.actor))[0]).toMatchObject({ name: 'Shree Gold Finance', status: 'ACTIVE', flag: 'PREFERRED' });
    await expect(proposeInstitution(t.db, banker.actor, { type: 'BANK', name: 'Shree Gold Finance' })).rejects.toBeInstanceOf(ValidationError);
  });

  it('a branch comes with its INSTITUTION custody location; the DB refuses an institution location on its own', async () => {
    const r = await addInstitutionBranch(t.db, banker.actor, { institutionId, name: 'Trichy Main', town: 'Tiruchirappalli', contactPhone: '9876543210', mmgcBranchId: branchId });
    ibId = r.branchId;
    const [loc] = await t.db.execute<{ kind: string; branch_id: string }>(sql`SELECT kind, branch_id FROM custody_locations WHERE id = ${r.custodyLocationId}`).then((x) => x.rows);
    expect(loc).toMatchObject({ kind: 'INSTITUTION', branch_id: branchId });
    await expect(t.db.execute(sql`INSERT INTO custody_locations (branch_id, kind, code, name, created_by) VALUES (${branchId}, 'INSTITUTION', 'LONE', 'Lone', ${md.id})`))
      .rejects.toMatchObject(dbError(/made with its institution branch/));
  });

  it('rate cards: v1 proposed, approved by an MD (never the Banker) — in force; v2 rejected with a reason; terms never change', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const v1 = await proposeRateCard(t.db, banker.actor, { branchId: ibId, terms, effectiveFrom: today });
    expect(v1.version).toBe(1);
    expect(await rateCardInForce(t.db, ibId, today)).toBeNull();
    await expect(decideRateCard(t.db, banker.actor, { rateCardId: v1.rateCardId, decision: 'APPROVE' })).rejects.toBeInstanceOf(ForbiddenError);
    await decideRateCard(t.db, md.actor, { rateCardId: v1.rateCardId, decision: 'APPROVE' });
    expect(await rateCardInForce(t.db, ibId, today)).toMatchObject({ version: 1, terms: { interest: { rateBpsPerYear: 900 } } });
    const v2 = await proposeRateCard(t.db, banker.actor, { branchId: ibId, terms: { ...terms, interest: { ...terms.interest, rateBpsPerYear: 1200 } }, effectiveFrom: today });
    await expect(decideRateCard(t.db, md.actor, { rateCardId: v2.rateCardId, decision: 'REJECT' })).rejects.toThrow(/why/);
    await decideRateCard(t.db, md2.actor, { rateCardId: v2.rateCardId, decision: 'REJECT', reason: 'Too costly' });
    await expect(decideRateCard(t.db, md.actor, { rateCardId: v2.rateCardId, decision: 'APPROVE' })).rejects.toThrow(/already decided/);
    expect((await rateCardInForce(t.db, ibId, today))!.version).toBe(1);
    await expect(t.db.execute(sql`UPDATE institution_rate_cards SET terms = '{}' WHERE id = ${v1.rateCardId}`)).rejects.toMatchObject(dbError(/never change/));
    await expect(t.db.execute(sql`INSERT INTO institution_rate_cards (branch_id, version, terms, effective_from, proposed_by) VALUES (${ibId}, 7, '{}', ${today}, ${banker.id})`))
      .rejects.toMatchObject(dbError(/follows the last one/));
    const d = await getInstitution(t.db, md.actor, institutionId, today);
    expect(d.branches[0]!.rateCards.map((c) => [c.version, c.state, c.inForce])).toEqual([[2, 'REJECTED', false], [1, 'APPROVED', true]]);
  });

  it('the OH stops new pledges with it; the proposer and approver must differ (DB)', async () => {
    await stopInstitution(t.db, oh.actor, { institutionId, reason: 'Auction notice to another customer' });
    expect((await listInstitutions(t.db, md.actor)).find((i) => i.id === institutionId)!.status).toBe('STOPPED');
    const { institutionId: other } = await proposeInstitution(t.db, banker.actor, { type: 'BANK', name: 'Indian Bank' });
    await expect(t.db.execute(sql`UPDATE institutions SET status = 'ACTIVE', approved_by = created_by, approved_at = now() WHERE id = ${other}`))
      .rejects.toMatchObject(dbError(/institutions_two_person/));
    expect(TwoPersonViolation).toBeDefined();
  });
});
