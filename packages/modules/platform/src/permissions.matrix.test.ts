import { describe, expect, it } from 'vitest';
import { ROLES, STEP_PERMISSIONS, type Role } from '@mmgc/domain';
import { ALL_BRANCH_ROLES, ForbiddenError, MFA_REQUIRED_ROLES, PERMISSIONS, assertCan, branchScope, can, type Actor, type Permission } from './index';

/** The whole matrix, written out. Any change to who can do what must change this table. */
const EXPECTED: Record<Permission, readonly Role[]> = {
  'admin.staff.manage': ['MD', 'IT_ADMIN', 'HR_ADMIN'],
  'admin.org.manage': ['MD', 'IT_ADMIN'],
  'settings.manage': ['MD'],
  'schemes.manage': ['MD'],
  'goldRate.propose': ['MD', 'OH', 'ACCOUNTS'],
  'goldRate.approve': ['MD'],
  'audit.view': ['MD', 'OH', 'COMPLIANCE', 'IT_ADMIN'],
  'dashboard.view': ['MD', 'OH'],
  'search.staff': ['MD', 'OH', 'IT_ADMIN', 'HR_ADMIN'],
  'customers.view': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION'],
  'customers.create': ['MD', 'OH', 'OPERATIONS'],
  'customers.edit': ['MD', 'OH', 'OPERATIONS', 'COMPLIANCE'],
  'kyc.reveal': ['COMPLIANCE'],
  'customers.review': ['COMPLIANCE'],
  'documents.upload': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'COMPLIANCE'],
  'documents.verify': ['COMPLIANCE'],
  'documents.auditPack': ['MD', 'COMPLIANCE'],
  'complaints.manage': ['MD', 'OH', 'OPERATIONS', 'COMPLIANCE'],
  'referrals.manage': ['MD', 'OH', 'MARKETING'],
  'import.run': ['MD', 'IT_ADMIN'],
  'import.commit': ['MD'],
  'loans.view': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION'],
  // Stage 3a
  'appraisal.create': ['OH', 'APPRAISER'],
  'requests.view': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'ACCOUNTS', 'COMPLIANCE'],
  'requests.raise': ['OH', 'OPERATIONS'],
  'requests.check': ['OH', 'APPRAISER'],
  'requests.approve.oh': ['MD', 'OH'],
  'requests.approve.md': ['MD'],
  // Product owner, 30 Nov (Q1): an OH or MD (not the raiser) closes an approved request before its payout.
  'requests.close': ['MD', 'OH'],
  'payout.prepare': ['ACCOUNTS'],
  'payout.check': ['OH', 'ACCOUNTS'],
  'loans.book': ['OH', 'ACCOUNTS'],
  'ledger.view': ['MD', 'OH', 'ACCOUNTS', 'COMPLIANCE'],
  // D-2 (controller decision, integration): dedicated ledger permissions instead of the stand-ins.
  'ledger.reverse.request': ['ACCOUNTS'],
  'ledger.reverse.approve': ['MD'],
  'ledger.accounts.manage': ['MD'],
  'ledger.openingBalances.post': ['MD'],
  'workflow.manage': ['MD'],
  'templates.manage': ['MD'],
  // Stage 4 (plan §3.5; Q16 proposal, controller-confirmed with the contract). No role was added to MFA_REQUIRED_ROLES (Q17 open).
  'custody.view': ['MD', 'OH', 'LOCKER', 'APPRAISER', 'OPERATIONS', 'BANKER', 'FIELD_RUNNER', 'COMPLIANCE', 'ACCOUNTS'],
  'custody.handover.give': ['OH', 'LOCKER', 'APPRAISER', 'FIELD_RUNNER', 'BANKER'],
  'custody.handover.receive': ['OH', 'LOCKER', 'APPRAISER', 'FIELD_RUNNER', 'BANKER', 'OPERATIONS'],
  'custody.freeze.flag': ['MD', 'OH', 'LOCKER', 'APPRAISER', 'FIELD_RUNNER', 'BANKER', 'COMPLIANCE'],
  'custody.verify': ['OH'],
  'custody.unfreeze.propose': ['OH'],
  'custody.unfreeze.confirm': ['MD'],
  'custody.locations.manage': ['MD', 'OH'],
  'custody.audit.run': ['LOCKER'],
  'custody.audit.countersign': ['OH', 'COMPLIANCE'],
  'custody.audit.schedule': ['MD'],
  'custody.audit.view': ['MD', 'OH', 'COMPLIANCE'],
  'custody.conflicts.resolve': ['OH'],
  'custody.opening.register': ['LOCKER', 'OH'],
  'custody.opening.confirm': ['OH', 'COMPLIANCE'],
  'insurance.manage': ['MD'],
  'insurance.view': ['MD', 'OH', 'ACCOUNTS'],
  'goldPosition.view': ['MD', 'OH', 'ACCOUNTS', 'BANKER', 'COMPLIANCE'],
  // Stage 3b (plan §2 "Permissions"; spec §2.9). Stage 4 replaced the plan's goldHandback.witness with custody.handover.receive.
  'payments.post': ['OPERATIONS', 'OH', 'ACCOUNTS'],
  'payments.reverse.request': ['ACCOUNTS', 'OH'],
  'payments.backdate.request': ['OPERATIONS', 'OH', 'ACCOUNTS'],
  'adjustment.request': ['OPERATIONS', 'OH', 'ACCOUNTS'],
  'credit.refund.request': ['ACCOUNTS', 'OH'],
  'topup.request': ['OPERATIONS', 'OH'],
  'partRelease.request': ['OPERATIONS', 'OH'],
  'closing.request': ['OPERATIONS', 'OH'],
  'renewal.request': ['OPERATIONS', 'OH'],
  'purchase.request': ['OPERATIONS', 'OH'],
  'purchase.approve': ['MD'],
  'stock.view': ['MD', 'OH', 'ACCOUNTS'],
  'emiLoan.request': ['OPERATIONS', 'OH'],
  'vehicle.manage': ['OPERATIONS', 'OH'],
  'policies.manage': ['MD'],
  'policies.pause': ['MD'],
  'policies.report.view': ['MD', 'OH'],
  'importedLoans.assignScheme': ['MD'],
  'openingCorrection.request': ['ACCOUNTS', 'MD'],
  // Stage 5 (spec §6 proposals; plan §3.5).
  'takeover.view': ['MD', 'OH', 'ACCOUNTS', 'OPERATIONS', 'APPRAISER', 'COMPLIANCE', 'FIELD_RUNNER'],
  'takeover.raise': ['OPERATIONS', 'OH', 'FIELD_RUNNER'],
  'takeover.receipt.confirm': ['OPERATIONS', 'OH'],
  'takeover.cancel': ['OH', 'OPERATIONS', 'FIELD_RUNNER'],
  'lenders.add': ['OPERATIONS', 'OH', 'FIELD_RUNNER'],
  'lenders.manage': ['OH', 'MD'],
  'lenders.approve': ['OH', 'MD'],
  'lenderAccounts.record': ['ACCOUNTS'],
  'lenderAccounts.verify': ['ACCOUNTS'],
  'bankAccounts.setUnavailable': ['ACCOUNTS'],
  'takeover.pay.prepare': ['ACCOUNTS'],
  'takeover.pay.check': ['ACCOUNTS'],
  'takeover.collect': ['FIELD_RUNNER'],
  'takeover.convert': ['OPERATIONS', 'OH'],
  'takeover.conversion.confirm': ['ACCOUNTS'],
  'takeover.backOut': ['OH'],
  'takeover.loss.request': ['OH'],
  'takeoverFunding.manage': ['OPERATIONS', 'OH'],
  'takeoverFunding.repayment.record': ['ACCOUNTS'],
  'moneyAtRisk.view': ['MD', 'OH', 'ACCOUNTS'],
  'takeover.intelligence.view': ['MD', 'OH'],
  'takeover.opening.record': ['ACCOUNTS'],
  'takeover.opening.confirm': ['OH'],
  'risk.view': ['MD', 'OH', 'COLLECTION', 'ACCOUNTS', 'COMPLIANCE'],
  'risk.stressTest': ['MD', 'OH'],
  'risk.revalue': ['MD', 'OH'],
  'collection.view.own': ['COLLECTION'],
  'collection.view.all': ['MD', 'OH'],
  'collection.assign': ['OH'],
  'collection.log': ['COLLECTION', 'OPERATIONS', 'OH'],
  'reminders.view': ['MD', 'OH', 'COLLECTION'],
  'reminders.send': ['COLLECTION'],
  'reminders.stop': ['MD', 'OH'],
  'templates.edit': ['MD', 'IT_ADMIN'],
  'templates.approve': ['MD'],
  'holidays.manage': ['MD'],
  'collection.reports': ['MD', 'OH', 'COLLECTION'],
  'collection.targets': ['MD', 'OH'],
  'waivers.request': ['COLLECTION', 'OPERATIONS'],
  'waivers.report': ['MD', 'OH'],
  'marginCall.view': ['MD', 'OH', 'COLLECTION'],
  'marginCall.approve': ['MD', 'OH'],
  'marginCall.extend': ['MD', 'OH'],
  'marginCall.send': ['OH', 'COLLECTION'],
  'recovery.view': ['MD', 'OH', 'COLLECTION'],
  'recovery.open': ['MD', 'OH'],
  'recovery.manage': ['MD', 'OH'],
  'recovery.approveSale': ['MD'],
  'recovery.sell': ['MD', 'OH'],
  'ipm.view': ['MD', 'OH', 'BANKER', 'ACCOUNTS', 'COMPLIANCE'],
  'pledges.view': ['MD', 'OH', 'BANKER', 'ACCOUNTS'],
  'pledges.manage': ['BANKER'],
  'pledges.receipt.confirm': ['ACCOUNTS'],
  'pledges.money': ['ACCOUNTS', 'MD'],
  'pledges.gap.accept': ['MD'],
  'pledges.notice.decide': ['MD'],
  'pledges.opening.differences': ['OH'],
  'pledges.opening.signoff': ['MD'],
  'pledges.optimiser': ['BANKER', 'OH', 'MD'],
  'investors.view': ['MD', 'INVESTMENT', 'ACCOUNTS', 'COMPLIANCE'],
  'investors.manage': ['INVESTMENT'],
  'investors.kyc.verify': ['COMPLIANCE'],
  'investors.tds': ['ACCOUNTS'],
  'investors.account.verify': ['ACCOUNTS'],
  'investors.hold': ['MD', 'INVESTMENT', 'ACCOUNTS', 'COMPLIANCE'],
  'investments.record': ['INVESTMENT'],
  'investments.confirm': ['ACCOUNTS'],
  'investments.payout.prepare': ['ACCOUNTS'],
  'investments.payout.pay': ['ACCOUNTS'],
  'funding.treasury.view': ['MD', 'OH', 'BANKER', 'ACCOUNTS'],
  'profit.view': ['MD', 'OH'],
  'bank.view': ['MD', 'OH', 'ACCOUNTS'],
  'bank.reconcile': ['ACCOUNTS'],
  'close.view': ['MD', 'OH', 'ACCOUNTS', 'OPERATIONS'],
  'close.count': ['ACCOUNTS', 'OPERATIONS'],
  'close.sign': ['ACCOUNTS', 'OH'],
  'close.reopen': ['MD'],
  'expenses.view': ['MD', 'OH', 'ACCOUNTS', 'OPERATIONS'],
  'expenses.submit': ['ACCOUNTS', 'OPERATIONS', 'OH'],
  'expenses.approve': ['ACCOUNTS', 'OH', 'MD'],
  'expenses.pay': ['ACCOUNTS'],
  'expenses.heads': ['MD'],
  'vendors.manage': ['ACCOUNTS'],
  'journals.view': ['MD', 'OH', 'ACCOUNTS'],
  'journals.prepare': ['ACCOUNTS'],
  'journals.check': ['ACCOUNTS', 'OH'],
  'tds.view': ['MD', 'OH', 'ACCOUNTS'],
  'compliance.flags.view': ['MD', 'COMPLIANCE'],
  'compliance.flags.decide': ['COMPLIANCE'],
  'kyc.rekyc.view': ['MD', 'OH', 'COMPLIANCE'],
  'kyc.risk': ['COMPLIANCE'],
  'deceased.report': ['OPERATIONS', 'OH', 'ACCOUNTS', 'COLLECTION', 'COMPLIANCE'],
  'deceased.confirm': ['OH'],
  'auditPack.download': ['MD', 'ACCOUNTS', 'COMPLIANCE'],
  'accounts.reports': ['MD', 'OH', 'ACCOUNTS'],
  'accounts.mapping': ['ACCOUNTS'],
  'accounts.export': ['MD', 'ACCOUNTS'],
  'hr.employees.view': ['MD', 'OH', 'HR_ADMIN'],
  'hr.employees.manage': ['HR_ADMIN'],
  'hr.secrets.reveal': ['HR_ADMIN'],
  'hr.secrets.verify': ['MD', 'HR_ADMIN'],
  'hr.employees.linkLogin': ['MD'],
  'attendance.self': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'BANKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION', 'INVESTMENT', 'MARKETING', 'HR_ADMIN', 'IT_ADMIN', 'FIELD_RUNNER'],
  'attendance.team.view': ['MD', 'OH', 'HR_ADMIN'],
  'attendance.lock': ['HR_ADMIN'],
  'attendance.branchLocation': ['MD', 'HR_ADMIN'],
  'leave.manage': ['HR_ADMIN'],
  'payroll.view': ['MD', 'OH', 'HR_ADMIN', 'ACCOUNTS'],
  'payroll.prepare': ['HR_ADMIN'],
  'payroll.review': ['OH'],
  'payroll.approve': ['MD'],
  'payroll.pay': ['ACCOUNTS'],
  'incentives.view': ['MD', 'OH', 'HR_ADMIN'],
  'incentives.prepare': ['HR_ADMIN'],
  'incentives.review': ['OH'],
  'incentives.approve': ['MD'],
  'performance.view': ['MD', 'OH', 'HR_ADMIN'],
  'advances.decide': ['MD'],
  'advances.pay': ['ACCOUNTS'],
  'claims.decide': ['MD', 'OH'],
  'exits.manage': ['MD', 'OH', 'HR_ADMIN'],
  'exits.clear': ['OH', 'LOCKER', 'ACCOUNTS', 'IT_ADMIN', 'HR_ADMIN'],
  'exits.settle': ['HR_ADMIN'],
  'exits.approve': ['MD'],
  'exits.pay': ['ACCOUNTS'],
  'ai.usage.view': ['MD', 'OH', 'IT_ADMIN'],
  'ai.resume': ['MD'],
  'signals.view': ['MD', 'OH', 'COMPLIANCE', 'COLLECTION'],
  'signals.scan': ['MD'],
  'photos.review': ['MD', 'OH'],
  'brief.view': ['MD', 'OH'],
  'brief.build': ['MD'],
  'ask.use': ['MD', 'OH'],
  'paymentLinks.create': ['OPERATIONS', 'OH', 'ACCOUNTS', 'COLLECTION'],
  'onlinePayments.view': ['MD', 'OH', 'ACCOUNTS'],
  'onlinePayments.post': ['ACCOUNTS'],
  'onlinePayments.refund': ['ACCOUNTS'],
  'onlinePayments.refundDecide': ['ACCOUNTS', 'OH', 'MD'],
  'whatsapp.view': ['MD', 'OH', 'COLLECTION', 'IT_ADMIN'],
  'whatsapp.consent': ['OPERATIONS', 'OH', 'COLLECTION', 'ACCOUNTS'],
  'whatsapp.templates': ['IT_ADMIN', 'MD'],
  'whatsapp.inbox': ['MD', 'OH', 'OPERATIONS', 'ACCOUNTS', 'COLLECTION', 'COMPLIANCE'],
  'whatsapp.reply': ['OPERATIONS', 'COLLECTION'],
  'ai.notes': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'BANKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION', 'INVESTMENT', 'MARKETING', 'HR_ADMIN', 'IT_ADMIN', 'FIELD_RUNNER'],
  'ipm.manage': ['BANKER'],
  'ipm.stop': ['MD', 'OH'],
  'ipm.kyc.verify': ['COMPLIANCE'],
  'ipm.account.verify': ['MD', 'ACCOUNTS'],
  'institutions.view': ['MD', 'OH', 'BANKER', 'ACCOUNTS'],
  'institutions.manage': ['BANKER'],
  'institutions.approve': ['MD'],
  'institutions.stop': ['MD', 'OH'],
};

describe('permission matrix', () => {
  it('every permission a chain step can require exists', () => {
    for (const p of STEP_PERMISSIONS) expect(PERMISSIONS).toContain(p);
  });
  it('booking needs exactly the people who check payouts (the system books on check)', () => {
    expect([...EXPECTED['loans.book']].sort()).toEqual([...EXPECTED['payout.check']].sort());
  });
  it('lists every permission exactly once', () => {
    expect([...PERMISSIONS].sort()).toEqual(Object.keys(EXPECTED).sort());
  });
  it('there are 14 roles', () => expect(ROLES).toHaveLength(14));
  it('Stage 4 two-person splits: nobody both proposes and confirms an unfreeze; the auditor never countersigns', () => {
    const overlap = (a: Permission, b: Permission) => EXPECTED[a].filter((r) => EXPECTED[b].includes(r));
    expect(overlap('custody.unfreeze.propose', 'custody.unfreeze.confirm')).toEqual([]);
    expect(overlap('custody.audit.run', 'custody.audit.countersign')).toEqual([]);
    // Verification is the OH's (the frozen lot goes to the OH who designated it; the DB checks the role too).
    expect(EXPECTED['custody.verify']).toEqual(EXPECTED['custody.unfreeze.propose']);
  });
  it('Stage 5 two-person splits: the people who convert never confirm the conversion; who records an opening never confirms it; the raiser never collects alone', () => {
    const overlap = (a: Permission, b: Permission) => EXPECTED[a].filter((r) => EXPECTED[b].includes(r));
    expect(overlap('takeover.convert', 'takeover.conversion.confirm')).toEqual([]);
    expect(overlap('takeover.opening.record', 'takeover.opening.confirm')).toEqual([]);
    // Same role, different people (service + DB CHECKs): lender adder ≠ approver, account recorder ≠ verifier, payout preparer ≠ checker.
    expect(EXPECTED['lenderAccounts.record']).toEqual(EXPECTED['lenderAccounts.verify']);
    expect(EXPECTED['takeover.pay.prepare']).toEqual(EXPECTED['takeover.pay.check']);
    expect(EXPECTED['takeover.intelligence.view']).toEqual(['MD', 'OH']);
  });
  it('Stage 4 did not change who needs 2-step sign-in (Q17 is open)', () => {
    expect([...MFA_REQUIRED_ROLES].sort()).toEqual(['ACCOUNTS', 'APPRAISER', 'COMPLIANCE', 'HR_ADMIN', 'IT_ADMIN', 'MD', 'OH']);
  });
  it('Stage 3b safeguards: policies and imported-loan schemes are MD-only; a payment reversal is never approved by a role that requests it', () => {
    for (const p of ['policies.manage', 'policies.pause', 'importedLoans.assignScheme', 'purchase.approve'] as const) expect(EXPECTED[p]).toEqual(['MD']);
    // PAYMENT_REVERSAL's seeded chain is an MD step: no role that requests a reversal holds requests.approve.md.
    expect(EXPECTED['payments.reverse.request'].filter((r) => EXPECTED['requests.approve.md'].includes(r))).toEqual([]);
    // Every 3b request is raised by a person (no system role), and only staff-facing roles take payments.
    expect(EXPECTED['payments.post']).not.toContain('MD');
  });
  for (const p of PERMISSIONS) {
    for (const r of ROLES) {
      const allowed = EXPECTED[p].includes(r);
      it(`${r} ${allowed ? 'can' : 'cannot'} ${p}`, () => expect(can([r], p)).toBe(allowed));
    }
  }
});

const actor = (roles: Role[], branchId = 'B1'): Actor => ({ staffId: 's', roles, branchId, ip: null });

describe('branch scope (D1)', () => {
  it('all-branch roles are MD, OH, Compliance, Accounts and IT Admin', () => {
    expect([...ALL_BRANCH_ROLES].sort()).toEqual(['ACCOUNTS', 'COMPLIANCE', 'IT_ADMIN', 'MD', 'OH']);
  });
  it('a branch role can act only on its own branch', () => {
    const ops = actor(['OPERATIONS']);
    expect(can(ops, 'customers.view')).toBe(true);
    expect(can(ops, 'customers.view', { branchId: 'B1' })).toBe(true);
    expect(can(ops, 'customers.view', { branchId: 'B2' })).toBe(false);
    expect(branchScope(ops, 'customers.view')).toBe('B1');
  });
  it('an all-branch role sees every branch', () => {
    expect(can(actor(['COMPLIANCE']), 'customers.view', { branchId: 'B2' })).toBe(true);
    expect(branchScope(actor(['MD']), 'customers.view')).toBeNull();
  });
  it('the branch freedom must come from a role that has the permission', () => {
    // IT Admin is all-branch but cannot view customers; Operations can, only in B1.
    const both = actor(['IT_ADMIN', 'OPERATIONS']);
    expect(can(both, 'customers.view', { branchId: 'B2' })).toBe(false);
    expect(branchScope(both, 'customers.view')).toBe('B1');
    expect(branchScope(both, 'audit.view')).toBeNull();
    // @ts-expect-error the permission is required (a missing one would count IT Admin's all-branch freedom)
    expect(() => branchScope(both)).toThrow();
  });
  it('null/undefined branchId means no branch check; role arrays still work', () => {
    expect(can(actor(['OPERATIONS']), 'customers.view', { branchId: null })).toBe(true);
    expect(can(['OPERATIONS'], 'customers.view')).toBe(true);
  });
  it('assertCan honours the branch', () => {
    expect(() => assertCan(actor(['OPERATIONS']), 'customers.view', { branchId: 'B2' })).toThrow(ForbiddenError);
    expect(() => assertCan(actor(['OPERATIONS']), 'customers.view', { branchId: 'B1' })).not.toThrow();
  });
});
