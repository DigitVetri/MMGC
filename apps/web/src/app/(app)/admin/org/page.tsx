import { Suspense } from 'react';
import { getTranslations } from 'next-intl/server';
import { listBranches, listConcerns } from '@mmgc/platform';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { OrgLists } from './org-lists';

export default async function OrgPage() {
  await requireUser({ permission: 'admin.org.manage' });
  const t = await getTranslations();
  const db = getDb();
  const [branches, concerns] = await Promise.all([listBranches(db), listConcerns(db)]);
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('org.title')} subtitle={t('org.subtitle')} />
      <Suspense>
        <OrgLists
          branches={branches.map((b) => ({ id: b.id, code: b.code, name: b.name, address: b.address, active: b.active }))}
          concerns={concerns.map((c) => ({ id: c.id, code: c.code, name: c.name, active: c.active }))}
        />
      </Suspense>
    </div>
  );
}
