import { getTranslations } from 'next-intl/server';
import { can } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { requireUser } from '@/server/session';
import { GlobalSearch } from './global-search';

/**
 * Global search. The text never travels in the URL (spec §2.8): the shell's box hands it over in sessionStorage and
 * the page searches by POST. An old `?q=` link is ignored (it would have put the text in history and access logs).
 */
export default async function SearchPage() {
  const user = await requireUser();
  const t = await getTranslations('search');
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title={t('title')} />
      <GlobalSearch canOpenStaff={can(user.roles, 'admin.staff.manage')} />
    </div>
  );
}
