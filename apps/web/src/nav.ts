import { can, type Permission, type Role } from '@mmgc/platform';

export type IconName = 'inbox' | 'search' | 'coins' | 'users' | 'building' | 'percent' | 'settings' | 'scroll';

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
  { href: '/admin/gold-rates', key: 'goldRates', icon: 'coins', section: 'manage', permission: 'goldRate.propose' },
  { href: '/admin/staff', key: 'staff', icon: 'users', section: 'manage', permission: 'admin.staff.manage' },
  { href: '/admin/org', key: 'org', icon: 'building', section: 'manage', permission: 'admin.org.manage' },
  { href: '/admin/schemes', key: 'schemes', icon: 'percent', section: 'manage', permission: 'schemes.manage' },
  { href: '/admin/settings', key: 'settings', icon: 'settings', section: 'manage', permission: 'settings.manage' },
  { href: '/admin/audit', key: 'audit', icon: 'scroll', section: 'manage', permission: 'audit.view' },
];

export const navFor = (roles: readonly Role[]) => NAV.filter((i) => !i.permission || can(roles, i.permission));
