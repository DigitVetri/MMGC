// Owner: T2 (registration wizard).
import { getTranslations } from 'next-intl/server';
import { branchScope, listBranches } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { RegistrationWizard } from './registration-wizard';

export default async function NewCustomerPage() {
  const user = await requireUser({ permission: 'customers.create' });
  const t = await getTranslations('registration');
  // Only all-branch roles choose the branch; everyone else registers into their own.
  const canChoose = branchScope(user.actor, 'customers.create') === null;
  const branches = canChoose ? (await listBranches(getDb(), { activeOnly: true })).map((b) => ({ id: b.id, name: b.name })) : null;
  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <RegistrationWizard staffId={user.actor.staffId} branches={branches} defaultBranchId={user.actor.branchId} />
    </div>
  );
}
