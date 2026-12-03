import { getTranslations } from 'next-intl/server';
import { AppShell } from '@/components/app-shell';
import { navFor } from '@/nav';
import { requireUser } from '@/server/session';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const t = await getTranslations();
  const nav = navFor(user.roles).map((i) => ({ href: i.href, label: t(`nav.${i.key}`), icon: i.icon, section: i.section }));
  return (
    <AppShell
      user={{ name: user.staff.name, roles: user.roles.map((r) => t(`roles.${r}`)).join(', ') }}
      nav={nav}
      labels={{
        work: t('nav.sectionWork'), takeovers: t('nav.sectionTakeovers'), custody: t('nav.sectionCustody'), funding: t('nav.sectionFunding'), manage: t('nav.sectionManage'), search: t('search.placeholder'),
        searchLabel: t('search.label'), menu: t('nav.menu'), menuTitle: t('nav.menuTitle'), closeMenu: t('nav.closeMenu'), signOut: t('nav.signOut'),
        theme: t('nav.theme'), account: t('nav.account'), skip: t('nav.skipToContent'), main: t('nav.main'),
      }}
    >
      {children}
    </AppShell>
  );
}
