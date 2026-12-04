import { can, type Permission, type Role } from '@mmgc/platform';

export type IconName =
  | 'inbox' | 'search' | 'coins' | 'users' | 'building' | 'percent' | 'settings' | 'scroll'
  | 'contact' | 'complaint' | 'handshake' | 'upload'
  | 'loan' | 'approval' | 'wallet' | 'ledger' | 'workflow' | 'template' | 'gem'
  // Stage 4
  | 'vault' | 'package' | 'chart' | 'audit' | 'lock' | 'shield' | 'truck' | 'mapPin' | 'archive'
  // Stage 3b
  | 'receipt' | 'cart' | 'trendUp' | 'calendar' | 'alarm' | 'bot' | 'fileCheck'
  // Stage 5
  | 'switch' | 'landmark' | 'risk' | 'banknote' | 'lightbulb' | 'history';

export interface NavItem {
  href: string;
  key: string;
  icon: IconName;
  section: 'work' | 'takeovers' | 'custody' | 'funding' | 'manage';
  permission?: Permission;
  /** Shown when the person has any of these (final review I5 / minor 6: confirmers and auditors reach their screens). */
  anyPermission?: readonly Permission[];
  /** Stage 4: only for these roles too (the runner's /field home). */
  roles?: readonly Role[];
}

export const NAV: NavItem[] = [
  { href: '/', key: 'myActions', icon: 'inbox', section: 'work' },
  { href: '/me/attendance', key: 'myAttendance', icon: 'inbox', section: 'work', permission: 'attendance.self' },
  { href: '/me/leave', key: 'myLeave', icon: 'inbox', section: 'work', permission: 'attendance.self' },
  { href: '/me/payslips', key: 'myPayslips', icon: 'inbox', section: 'work', permission: 'attendance.self' },
  { href: '/me/incentive', key: 'myIncentive', icon: 'inbox', section: 'work', permission: 'attendance.self' },
  { href: '/me/claims', key: 'myClaims', icon: 'inbox', section: 'work', permission: 'attendance.self' },
  { href: '/search', key: 'search', icon: 'search', section: 'work' },
  { href: '/customers', key: 'customers', icon: 'contact', section: 'work', permission: 'customers.view' },
  // Stage 3a: loans (journey starts from /loans/new), approvals (requests + My actions items), payouts
  { href: '/loans', key: 'loans', icon: 'loan', section: 'work', permission: 'loans.view' },
  // Stage 3a: the appraiser's queue (Operations hands customers over with requestAppraisal).
  { href: '/appraisals', key: 'appraisals', icon: 'gem', section: 'work', permission: 'appraisal.create' },
  { href: '/approvals', key: 'approvals', icon: 'approval', section: 'work', permission: 'requests.view' },
  { href: '/accounts/payouts', key: 'payouts', icon: 'wallet', section: 'work', permission: 'payout.check' },
  { href: '/complaints', key: 'complaints', icon: 'complaint', section: 'work', permission: 'complaints.manage' },
  // Stage 3b (servicing, purchase, EMI loans, policies; plan §2 "Web").
  { href: '/payments', key: 'payments', icon: 'receipt', section: 'work', permission: 'payments.post' },
  { href: '/payments/online', key: 'onlinePayments', icon: 'receipt', section: 'work', permission: 'onlinePayments.view' },
  { href: '/whatsapp/inbox', key: 'whatsappInbox', icon: 'ledger', section: 'work', permission: 'whatsapp.inbox' },
  { href: '/whatsapp/outbox', key: 'whatsapp', icon: 'ledger', section: 'work', permission: 'whatsapp.view' },
  { href: '/payments/links', key: 'paymentLinks', icon: 'receipt', section: 'work', permission: 'paymentLinks.create' },
  { href: '/loans/top-up-eligible', key: 'topUpEligible', icon: 'trendUp', section: 'work', permission: 'topup.request' },
  { href: '/loans/renewals-due', key: 'renewalsDue', icon: 'calendar', section: 'work', permission: 'renewal.request' },
  { href: '/loans/emi-overdue', key: 'emiOverdue', icon: 'alarm', section: 'work', permission: 'loans.view' },
  { href: '/purchases', key: 'purchases', icon: 'cart', section: 'work', permission: 'purchase.request' },
  // Stage 6 · A: the dashboard (MD, OH) and the loans by risk band.
  { href: '/dashboard', key: 'dashboard', icon: 'chart', section: 'work', permission: 'dashboard.view' },
  { href: '/risk/bands', key: 'riskBands', icon: 'risk', section: 'work', permission: 'risk.view' },
  // Stage 6 · B: the collectors' morning list.
  { href: '/collection', key: 'collection', icon: 'alarm', section: 'work', anyPermission: ['collection.view.own', 'collection.view.all'] },
  // Stage 6 · D: the reminders queue and the WhatsApp message templates (an MD approves).
  { href: '/collection/reminders', key: 'reminders', icon: 'inbox', section: 'work', permission: 'reminders.view' },
  { href: '/collection/reports', key: 'collectionReports', icon: 'chart', section: 'work', permission: 'collection.reports' },
  { href: '/collection/margin-calls', key: 'marginCalls', icon: 'inbox', section: 'work', permission: 'marginCall.view' },
  { href: '/collection/recovery', key: 'recovery', icon: 'inbox', section: 'work', permission: 'recovery.view' },
  { href: '/collection/waivers', key: 'waivers', icon: 'chart', section: 'work', permission: 'waivers.report' },
  { href: '/collection/templates', key: 'messageTemplates', icon: 'template', section: 'work', anyPermission: ['templates.edit', 'templates.approve'] },
  // Stage 5: "Takeovers" (plan §3.9), by permission.
  { href: '/takeovers', key: 'takeovers', icon: 'switch', section: 'takeovers', permission: 'takeover.view' },
  { href: '/takeovers/money-at-risk', key: 'moneyAtRisk', icon: 'risk', section: 'takeovers', permission: 'moneyAtRisk.view' },
  { href: '/takeovers/funding', key: 'takeoverFunding', icon: 'banknote', section: 'takeovers', anyPermission: ['takeoverFunding.manage', 'takeoverFunding.repayment.record'] },
  { href: '/takeovers/intelligence', key: 'takeoverIntelligence', icon: 'lightbulb', section: 'takeovers', permission: 'takeover.intelligence.view' },
  { href: '/takeovers/opening', key: 'takeoverOpening', icon: 'history', section: 'takeovers', anyPermission: ['takeover.opening.record', 'takeover.opening.confirm'] },
  { href: '/lenders', key: 'lenders', icon: 'landmark', section: 'takeovers', anyPermission: ['lenders.add', 'lenders.manage', 'lenderAccounts.record', 'lenderAccounts.verify'] },
  // Stage 7: "Funding" — IPM members and institutions (A); pledges, investors, treasury follow.
  { href: '/profit', key: 'profit', icon: 'chart', section: 'funding', permission: 'profit.view' },
  { href: '/funding/treasury', key: 'treasury', icon: 'banknote', section: 'funding', permission: 'funding.treasury.view' },
  { href: '/funding/ipm-members', key: 'ipmMembers', icon: 'users', section: 'funding', permission: 'ipm.view' },
  { href: '/funding/institutions', key: 'institutions', icon: 'landmark', section: 'funding', permission: 'institutions.view' },
  { href: '/funding/pledges', key: 'pledges', icon: 'landmark', section: 'funding', permission: 'pledges.view' },
  { href: '/investors', key: 'investors', icon: 'users', section: 'funding', permission: 'investors.view' },
  { href: '/investments', key: 'investments', icon: 'banknote', section: 'funding', permission: 'investors.view' },
  { href: '/accounts/bank-accounts', key: 'bankAccounts', icon: 'wallet', section: 'manage', permission: 'bankAccounts.setUnavailable' },
  // Stage 4: "Gold & custody" (plan §3.9). The runner's phone-first home is /field (FIELD_RUNNER lands there).
  { href: '/field', key: 'field', icon: 'mapPin', section: 'custody', permission: 'custody.view', roles: ['FIELD_RUNNER'] },
  { href: '/custody', key: 'custody', icon: 'vault', section: 'custody', permission: 'custody.view' },
  { href: '/custody/lots', key: 'custodyLots', icon: 'package', section: 'custody', permission: 'custody.view' },
  { href: '/custody/transit', key: 'custodyTransit', icon: 'truck', section: 'custody', permission: 'goldPosition.view' },
  { href: '/custody/position', key: 'goldPosition', icon: 'chart', section: 'custody', permission: 'goldPosition.view' },
  { href: '/custody/audits', key: 'custodyAudits', icon: 'audit', section: 'custody', anyPermission: ['custody.audit.view', 'custody.audit.run'] },
  { href: '/custody/opening', key: 'custodyOpening', icon: 'archive', section: 'custody', anyPermission: ['custody.opening.register', 'custody.opening.confirm'] },
  { href: '/custody/locations', key: 'custodyLocations', icon: 'lock', section: 'custody', permission: 'custody.locations.manage' },
  { href: '/custody/insurance', key: 'insurance', icon: 'shield', section: 'custody', permission: 'insurance.view' },
  { href: '/admin/gold-rates', key: 'goldRates', icon: 'coins', section: 'manage', permission: 'goldRate.propose' },
  { href: '/stock', key: 'stock', icon: 'package', section: 'manage', permission: 'stock.view' },
  { href: '/policies/report', key: 'policiesReport', icon: 'fileCheck', section: 'manage', permission: 'policies.report.view' },
  { href: '/admin/policies', key: 'policies', icon: 'bot', section: 'manage', permission: 'policies.manage' },
  { href: '/admin/imported-loans', key: 'importedLoans', icon: 'archive', section: 'manage', permission: 'importedLoans.assignScheme' },
  { href: '/referrals', key: 'referrals', icon: 'handshake', section: 'manage', permission: 'referrals.manage' },
  { href: '/accounts/ledger', key: 'ledger', icon: 'ledger', section: 'manage', permission: 'ledger.view' },
  { href: '/accounts/bank', key: 'bank', icon: 'ledger', section: 'manage', permission: 'bank.view' },
  { href: '/accounts/close', key: 'close', icon: 'ledger', section: 'manage', permission: 'close.view' },
  { href: '/accounts/expenses', key: 'expenses', icon: 'ledger', section: 'manage', permission: 'expenses.view' },
  { href: '/accounts/journals', key: 'journals', icon: 'ledger', section: 'manage', permission: 'journals.view' },
  { href: '/accounts/tds', key: 'tds', icon: 'ledger', section: 'manage', permission: 'tds.view' },
  { href: '/compliance/flags', key: 'complianceFlags', icon: 'ledger', section: 'manage', permission: 'compliance.flags.view' },
  { href: '/hr/attendance', key: 'teamAttendance', icon: 'ledger', section: 'manage', permission: 'attendance.team.view' },
  { href: '/hr/leave', key: 'hrLeave', icon: 'ledger', section: 'manage', permission: 'leave.manage' },
  { href: '/hr/payroll', key: 'payroll', icon: 'ledger', section: 'manage', permission: 'payroll.view' },
  { href: '/hr/incentives', key: 'incentives', icon: 'ledger', section: 'manage', permission: 'incentives.view' },
  { href: '/hr/performance', key: 'performance', icon: 'ledger', section: 'manage', permission: 'performance.view' },
  { href: '/hr/advances', key: 'staffMoney', icon: 'ledger', section: 'manage', anyPermission: ['advances.decide', 'advances.pay', 'claims.decide'] },
  { href: '/hr/exits', key: 'exits', icon: 'ledger', section: 'manage', anyPermission: ['exits.manage', 'exits.clear', 'exits.pay'] },
  { href: '/brief', key: 'brief', icon: 'ledger', section: 'manage', permission: 'brief.view' },
  { href: '/ask', key: 'ask', icon: 'ledger', section: 'manage', permission: 'ask.use' },
  { href: '/signals', key: 'signals', icon: 'ledger', section: 'manage', permission: 'signals.view' },
  { href: '/compliance/mismatches', key: 'mismatches', icon: 'ledger', section: 'manage', permission: 'documents.verify' },
  { href: '/ai/usage', key: 'aiUsage', icon: 'ledger', section: 'manage', permission: 'ai.usage.view' },
  { href: '/hr/employees', key: 'employees', icon: 'ledger', section: 'manage', permission: 'hr.employees.view' },
  { href: '/accounts/reports', key: 'statements', icon: 'ledger', section: 'manage', permission: 'accounts.reports' },
  { href: '/accounts/export', key: 'tallyExport', icon: 'ledger', section: 'manage', permission: 'accounts.reports' },
  { href: '/compliance/rekyc', key: 'rekyc', icon: 'ledger', section: 'manage', anyPermission: ['kyc.rekyc.view', 'deceased.report'] },
  { href: '/accounts/audit-pack', key: 'auditPack', icon: 'ledger', section: 'manage', permission: 'auditPack.download' },
  { href: '/admin/staff', key: 'staff', icon: 'users', section: 'manage', permission: 'admin.staff.manage' },
  { href: '/admin/org', key: 'org', icon: 'building', section: 'manage', permission: 'admin.org.manage' },
  { href: '/admin/schemes', key: 'schemes', icon: 'percent', section: 'manage', permission: 'schemes.manage' },
  { href: '/admin/workflow', key: 'workflow', icon: 'workflow', section: 'manage', permission: 'workflow.manage' },
  { href: '/admin/templates', key: 'templates', icon: 'template', section: 'manage', permission: 'templates.manage' },
  { href: '/admin/settings', key: 'settings', icon: 'settings', section: 'manage', permission: 'settings.manage' },
  { href: '/admin/import', key: 'import', icon: 'upload', section: 'manage', permission: 'import.run' },
  { href: '/admin/audit', key: 'audit', icon: 'scroll', section: 'manage', permission: 'audit.view' },
];

export const navFor = (roles: readonly Role[]) =>
  NAV.filter((i) => (!i.permission || can(roles, i.permission)) && (!i.anyPermission || i.anyPermission.some((p) => can(roles, p)))
    && (!i.roles || i.roles.some((r) => roles.includes(r))));

/** Stage 4: staff whose only role is FIELD_RUNNER land on /field (the phone-first runner home) instead of /. */
export const landsOnField = (roles: readonly Role[]) => roles.length > 0 && roles.every((r) => r === 'FIELD_RUNNER');
