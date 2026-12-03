// Owner: Stage 5 track A. /lenders — other lenders customers come from and new lenders that repay MMGC: the list (new
// ones to check first; filtered on the page — no names in URLs) and adding a lender (it waits for an OH / MD's check).
import { getTranslations } from 'next-intl/server';
import { LENDER_KINDS } from '@mmgc/domain';
import { SettingNotSetError, can, getRequiredSetting } from '@mmgc/platform';
import { listLenders } from '@mmgc/takeovers';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { AddLenderForm, LenderList } from './_a/views';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const user = await requireUser({ anyPermission: ['lenders.add', 'lenders.manage', 'lenderAccounts.record', 'lenderAccounts.verify'] });
  const t = await getTranslations('lenders');
  const db = getDb();
  const rows = await listLenders(db, user.actor, {});
  const types = can(user.actor, 'lenders.add')
    ? await getRequiredSetting(db, 'takeover.lenderTypes').catch((e: unknown) => { if (e instanceof SettingNotSetError) return null; throw e; })
    : undefined;
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {types !== undefined && (
        <Card>
          <CardHeader title={t('addTitle')} />
          <CardBody>
            {types === null ? <Alert tone="warn">{t('typesMissing')}</Alert> : <AddLenderForm kinds={LENDER_KINDS.filter((k) => types.allowed.includes(k))} />}
          </CardBody>
        </Card>
      )}
      <Card>
        <CardHeader title={t('listTitle', { count: rows.length })} />
        <CardBody>
          <LenderList rows={rows.map((l) => ({
            id: l.id, label: [l.name, l.branchName, l.town].filter(Boolean).join(', '), kind: l.kind, status: l.status, warning: l.doNotTakeOver,
            newLender: l.isNewLender, source: l.isSource,
          }))} />
        </CardBody>
      </Card>
    </div>
  );
}
