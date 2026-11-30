// Owner: T2 (registration wizard).
import { getTranslations } from 'next-intl/server';
import { branchScope, getSetting, listBranches } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { RegistrationWizard } from './registration-wizard';

export default async function NewCustomerPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const user = await requireUser({ permission: 'customers.create' });
  const t = await getTranslations('registration');
  // Only all-branch roles choose the branch; everyone else registers into their own.
  const canChoose = branchScope(user.actor, 'customers.create') === null;
  const db = getDb();
  const branches = canChoose ? (await listBranches(db, { activeOnly: true })).map((b) => ({ id: b.id, name: b.name })) : null;
  const [limits, defaultLanguage] = await Promise.all([getSetting(db, 'customers.limits'), getSetting(db, 'customers.defaultLanguage')]);
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <RegistrationWizard
        staffId={user.actor.staffId} branches={branches} defaultBranchId={user.actor.branchId}
        maxPhones={limits.phonesPerCustomer} defaultLanguage={defaultLanguage}
        next={typeof next === 'string' ? next : null}
      />
    </div>
  );
}
