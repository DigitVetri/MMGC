import { describe, expect, it } from 'vitest';
import { landsOnField, navFor } from './nav';

/** Stage 5 items are checked in their own test below; the earlier stages' expectations stay as they were. */
const STAGE5 = ['takeovers', 'moneyAtRisk', 'takeoverFunding', 'takeoverIntelligence', 'takeoverOpening', 'lenders', 'bankAccounts'];
const STAGE6 = ['dashboard', 'riskBands', 'collection', 'reminders', 'collectionReports', 'marginCalls', 'recovery', 'waivers', 'messageTemplates'];
const keys = (roles: Parameters<typeof navFor>[0]) => navFor(roles).map((i) => i.key).filter((k) => !STAGE5.includes(k) && !STAGE6.includes(k));
const stage6 = (roles: Parameters<typeof navFor>[0]) => navFor(roles).filter((i) => STAGE6.includes(i.key)).map((i) => i.key);
const stage5 = (roles: Parameters<typeof navFor>[0]) => navFor(roles).filter((i) => STAGE5.includes(i.key)).map((i) => i.key);

describe('navFor', () => {
  it('a collector sees only work items, including customers', () => {
    expect(keys(['COLLECTION'])).toEqual(['myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'customers', 'loans', 'whatsappInbox', 'whatsapp', 'paymentLinks', 'emiOverdue', 'signals', 'rekyc']);
  });
  it('operations see customers and complaints; compliance also sees the audit log', () => {
    expect(keys(['OPERATIONS'])).toEqual([
      'myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'customers', 'loans', 'approvals', 'complaints', 'payments', 'whatsappInbox', 'paymentLinks', 'topUpEligible', 'renewalsDue', 'emiOverdue', 'purchases', 'custody',
      'custodyLots', 'close', 'expenses', 'rekyc',
    ]);
    expect(keys(['COMPLIANCE'])).toEqual([
      'myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'customers', 'loans', 'approvals', 'complaints', 'whatsappInbox', 'emiOverdue', 'ipmMembers', 'investors', 'investments', 'custody', 'custodyLots', 'custodyTransit', 'goldPosition',
      'custodyAudits',
      // Final review I5: Compliance confirms opening lots.
      'custodyOpening', 'ledger', 'complianceFlags', 'signals', 'mismatches', 'rekyc', 'auditPack', 'audit',
    ]);
  });
  it('marketing manages referral partners only', () => {
    expect(keys(['MARKETING'])).toEqual(['myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'referrals']);
  });
  it('an MD sees business settings and gold rates', () => {
    expect(keys(['MD'])).toEqual([
      'myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'customers', 'loans', 'approvals', 'complaints', 'onlinePayments', 'whatsappInbox', 'whatsapp', 'emiOverdue', 'profit', 'treasury', 'ipmMembers', 'institutions', 'pledges', 'investors', 'investments', 'custody', 'custodyLots', 'custodyTransit',
      'goldPosition', 'custodyAudits', 'custodyLocations', 'insurance', 'goldRates', 'stock', 'policiesReport', 'policies', 'importedLoans', 'referrals', 'ledger', 'bank', 'close', 'expenses', 'journals', 'tds', 'complianceFlags', 'teamAttendance', 'payroll', 'incentives', 'performance', 'staffMoney', 'exits', 'brief', 'ask', 'signals', 'aiUsage', 'employees', 'statements', 'tallyExport', 'rekyc', 'auditPack', 'staff',
      'org', 'schemes', 'workflow', 'templates', 'settings', 'import', 'audit',
    ]);
  });
  it('Stage 3a: accounts prepare/check payouts and see the ledger; appraisers see their queue, loans and approvals', () => {
    expect(keys(['ACCOUNTS'])).toEqual([
      'myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'customers', 'loans', 'approvals', 'payouts', 'payments', 'onlinePayments', 'whatsappInbox', 'paymentLinks', 'emiOverdue', 'treasury', 'ipmMembers', 'institutions', 'pledges', 'investors', 'investments', 'custody', 'custodyLots',
      'custodyTransit', 'goldPosition', 'insurance', 'goldRates', 'stock', 'ledger', 'bank', 'close', 'expenses', 'journals', 'tds', 'payroll', 'staffMoney', 'exits', 'statements', 'tallyExport', 'rekyc', 'auditPack',
    ]);
    expect(keys(['APPRAISER'])).toEqual(['myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'customers', 'loans', 'appraisals', 'approvals', 'emiOverdue', 'custody', 'custodyLots']);
  });
  it('IT Admin manages staff and branches but not business rules', () => {
    expect(keys(['IT_ADMIN'])).toEqual(['myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'whatsapp', 'exits', 'aiUsage', 'staff', 'org', 'import', 'audit']);
  });
  it('Stage 4: the Gold & custody section — the runner\'s /field home, the Locker\'s lots, audits and opening lots, the OH\'s lockers', () => {
    expect(keys(['FIELD_RUNNER'])).toEqual(['myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'field', 'custody', 'custodyLots']);
    // Final review minor 6: the Locker person runs audits, so they see the audits list too.
    expect(keys(['LOCKER'])).toEqual(['myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'customers', 'loans', 'emiOverdue', 'custody', 'custodyLots', 'custodyAudits', 'custodyOpening', 'exits']);
    expect(keys(['OH'])).toEqual(expect.arrayContaining(['custody', 'custodyLots', 'custodyTransit', 'goldPosition', 'custodyAudits', 'custodyOpening',
      'custodyLocations', 'insurance']));
    expect(navFor(['OH']).filter((i) => i.section === 'custody').every((i) => i.href.startsWith('/custody'))).toBe(true);
    expect(keys(['BANKER'])).toEqual(['myActions', 'myAttendance', 'myLeave', 'myPayslips', 'myIncentive', 'myClaims', 'search', 'treasury', 'ipmMembers', 'institutions', 'pledges', 'custody', 'custodyLots', 'custodyTransit', 'goldPosition']);
  });
  it('Stage 3b: servicing entries per permission (payments, top-up, renewals, purchases, stock, policies, imported loans)', () => {
    expect(keys(['OH'])).toEqual(expect.arrayContaining(['payments', 'topUpEligible', 'renewalsDue', 'emiOverdue', 'purchases', 'stock', 'policiesReport']));
    expect(keys(['OH'])).not.toContain('policies');
    expect(keys(['MD'])).toEqual(expect.arrayContaining(['policies', 'importedLoans', 'stock']));
    expect(keys(['MD'])).not.toContain('payments');
  });
  it('Stage 4: only a field runner lands on /field', () => {
    expect(landsOnField(['FIELD_RUNNER'])).toBe(true);
    expect(landsOnField(['FIELD_RUNNER', 'LOCKER'])).toBe(false);
    expect(landsOnField([])).toBe(false);
  });
  it('Stage 6: the dashboard (MD, OH), the risk bands (risk.view) and the collection list', () => {
    expect(stage6(['MD'])).toEqual(['dashboard', 'riskBands', 'collection', 'reminders', 'collectionReports', 'marginCalls', 'recovery', 'waivers', 'messageTemplates']);
    expect(stage6(['OH'])).toEqual(['dashboard', 'riskBands', 'collection', 'reminders', 'collectionReports', 'marginCalls', 'recovery', 'waivers']);
    expect(stage6(['COLLECTION'])).toEqual(['riskBands', 'collection', 'reminders', 'collectionReports', 'marginCalls', 'recovery']);
    expect(stage6(['IT_ADMIN'])).toEqual(['messageTemplates']);
    expect(stage6(['OPERATIONS'])).toEqual([]);
  });
  it('Stage 5: the Takeovers section by permission (spec §6 proposals)', () => {
    expect(stage5(['OPERATIONS'])).toEqual(['takeovers', 'takeoverFunding', 'lenders']);
    expect(stage5(['ACCOUNTS'])).toEqual(['takeovers', 'moneyAtRisk', 'takeoverFunding', 'takeoverOpening', 'lenders', 'bankAccounts']);
    expect(stage5(['OH'])).toEqual(['takeovers', 'moneyAtRisk', 'takeoverFunding', 'takeoverIntelligence', 'takeoverOpening', 'lenders']);
    expect(stage5(['MD'])).toEqual(['takeovers', 'moneyAtRisk', 'takeoverIntelligence', 'lenders']);
    expect(stage5(['FIELD_RUNNER'])).toEqual(['takeovers', 'lenders']);
    expect(stage5(['COLLECTION'])).toEqual([]);
    expect(navFor(['OH']).filter((i) => i.section === 'takeovers').map((i) => i.key)).not.toContain('bankAccounts');
  });
});
