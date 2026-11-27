import { getTranslations } from 'next-intl/server';
import { listBranches, listConcerns } from '@mmgc/platform';
import { Badge, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreateBranchForm, CreateConcernForm, EditBranchForm, EditConcernForm } from './org-forms';

export default async function OrgPage() {
  await requireUser({ permission: 'admin.org.manage' });
  const t = await getTranslations();
  const db = getDb();
  const [branches, concerns] = await Promise.all([listBranches(db), listConcerns(db)]);
  const status = (active: boolean) => (active ? <Badge tone="ok">{t('common.active')}</Badge> : <Badge>{t('common.inactive')}</Badge>);
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('org.title')} subtitle={t('org.subtitle')} />
      <Card>
        <CardHeader title={t('org.branches')} />
        <CardBody className="space-y-4">
          <CreateBranchForm />
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr><th className="py-2">{t('org.code')}</th><th>{t('org.name')}</th><th>{t('org.address')}</th><th /></tr>
            </thead>
            <tbody>
              {branches.map((b) => (
                <tr key={b.id} className="border-t border-line align-top">
                  <td className="py-2 font-mono">{b.code}</td>
                  <td className="py-2">{b.name}</td>
                  <td className="py-2 text-muted">{b.address}</td>
                  <td className="py-2 text-right">
                    <details>
                      <summary className="cursor-pointer text-accent">{status(b.active)} {t('common.edit')}</summary>
                      <div className="pt-3 text-left"><EditBranchForm branch={b} /></div>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('org.concerns')} />
        <CardBody className="space-y-4">
          <CreateConcernForm />
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr><th className="py-2">{t('org.code')}</th><th>{t('org.name')}</th><th /></tr>
            </thead>
            <tbody>
              {concerns.map((c) => (
                <tr key={c.id} className="border-t border-line align-top">
                  <td className="py-2 font-mono">{c.code}</td>
                  <td className="py-2">{c.name}</td>
                  <td className="py-2 text-right">
                    <details>
                      <summary className="cursor-pointer text-accent">{status(c.active)} {t('common.edit')}</summary>
                      <div className="pt-3 text-left"><EditConcernForm concern={c} /></div>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardBody>
      </Card>
    </div>
  );
}
