import { can, type Permission, type Role } from '@mmgc/platform';

export type IconName =
  | 'inbox' | 'search' | 'coins' | 'users' | 'building' | 'percent' | 'settings' | 'scroll'
  | 'contact' | 'complaint' | 'handshake' | 'upload'
  | 'loan' | 'approval' | 'wallet' | 'ledger' | 'workflow' | 'template' | 'gem';

export interface NavItem {
  href: string;
  key: string;
  icon: IconName;
  section: 'work' | 'manage';
  permission?: Permission;
}

export const NAV: NavItem[] = [
  { href: '/', key: 'myActions', icon: 'inbox', section: 'work' },
  { href: '/search', key: 'search', icon: 'search', section: 'work' },
  { href: '/customers', key: 'customers', icon: 'contact', section: 'work', permission: 'customers.view' },
  // Stage 3a: loans (journey starts from /loans/new), approvals (requests + My actions items), payouts
  { href: '/loans', key: 'loans', icon: 'loan', section: 'work', permission: 'loans.view' },
  // Stage 3a: the appraiser's queue (Operations hands customers over with requestAppraisal).
  { href: '/appraisals', key: 'appraisals', icon: 'gem', section: 'work', permission: 'appraisal.create' },
  { href: '/approvals', key: 'approvals', icon: 'approval', section: 'work', permission: 'requests.view' },
  { href: '/accounts/payouts', key: 'payouts', icon: 'wallet', section: 'work', permission: 'payout.check' },
  { href: '/complaints', key: 'complaints', icon: 'complaint', section: 'work', permission: 'complaints.manage' },
  { href: '/admin/gold-rates', key: 'goldRates', icon: 'coins', section: 'manage', permission: 'goldRate.propose' },
  { href: '/referrals', key: 'referrals', icon: 'handshake', section: 'manage', permission: 'referrals.manage' },
  { href: '/accounts/ledger', key: 'ledger', icon: 'ledger', section: 'manage', permission: 'ledger.view' },
  { href: '/admin/staff', key: 'staff', icon: 'users', section: 'manage', permission: 'admin.staff.manage' },
  { href: '/admin/org', key: 'org', icon: 'building', section: 'manage', permission: 'admin.org.manage' },
  { href: '/admin/schemes', key: 'schemes', icon: 'percent', section: 'manage', permission: 'schemes.manage' },
  { href: '/admin/workflow', key: 'workflow', icon: 'workflow', section: 'manage', permission: 'workflow.manage' },
  { href: '/admin/templates', key: 'templates', icon: 'template', section: 'manage', permission: 'templates.manage' },
  { href: '/admin/settings', key: 'settings', icon: 'settings', section: 'manage', permission: 'settings.manage' },
  { href: '/admin/import', key: 'import', icon: 'upload', section: 'manage', permission: 'import.run' },
  { href: '/admin/audit', key: 'audit', icon: 'scroll', section: 'manage', permission: 'audit.view' },
];

export const navFor = (roles: readonly Role[]) => NAV.filter((i) => !i.permission || can(roles, i.permission));
