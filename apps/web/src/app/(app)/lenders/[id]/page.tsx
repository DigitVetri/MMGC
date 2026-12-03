// Owner: Stage 5 track A. /lenders/[id] — one lender: details, the OH / MD's check (not by the person who added it), the
// "do not take over from" warning, active / inactive, and its payment accounts (recorded by one Accounts person with a
// proof, verified by another; a change retires the old one). Account numbers are never shown in full.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { NotFoundError, can } from '@mmgc/platform';
import { getLender, listLenderAccounts } from '@mmgc/takeovers';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ApproveLender, LenderStatus, LenderWarning, RecordAccountForm, RetireAccount, VerifyAccount } from '../_a/views';

export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ anyPermission: ['lenders.add', 'lenders.manage', 'lenderAccounts.record', 'lenderAccounts.verify'] });
  const { id } = await params;
  const t = await getTranslations('lenders');
  const db = getDb();
  // An id that does not exist shows an in-page message, not the 404 page.
  const l = UUID.test(id) ? await getLender(db, user.actor, id).catch((e: unknown) => { if (e instanceof NotFoundError) return null; throw e; }) : null;
  if (!l) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <PageHeader title={t('detailTitle')} />
        <Alert tone="danger">{t('notFound')}</Alert>
        <Link href="/lenders" className={buttonClass('secondary')}>{t('backToList')}</Link>
      </div>
    );
  }
  const accounts = await listLenderAccounts(db, user.actor, id);
  const a = user.actor;
  const mayApprove = l.status === 'NEW_UNCHECKED' && can(a, 'lenders.approve') && l.addedBy !== a.staffId;
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={[l.name, l.branchName, l.town].filter(Boolean).join(', ')} subtitle={t(`kinds.${l.kind}`)}
        actions={<Badge tone={l.status === 'ACTIVE' ? 'ok' : l.status === 'NEW_UNCHECKED' ? 'warn' : 'neutral'}>{t(`statuses.${l.status}`)}</Badge>} />
      <Card>
        <CardHeader title={t('detailsTitle')} />
        <CardBody className="space-y-4">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">{t('roles')}</dt>
            <dd>{[l.isSource ? t('sourceRole') : null, l.isNewLender ? t('newLenderRole') : null].filter(Boolean).join(' · ')}</dd>
            <dt className="text-muted">{t('phone')}</dt><dd>{l.contactPhone ?? '—'}</dd>
            <dt className="text-muted">{t('releaseHours')}</dt><dd className="tabular-nums">{l.usualReleaseHours ?? '—'}</dd>
            <dt className="text-muted">{t('addedBy')}</dt><dd>{l.addedByName}</dd>
            <dt className="text-muted">{t('approvedBy')}</dt><dd>{l.approvedByName ?? '—'}</dd>
          </dl>
          {l.doNotTakeOver && <p className="text-sm"><Badge tone="danger">{t('warningBadge')}</Badge> {l.doNotTakeOverReason}</p>}
          {l.status === 'NEW_UNCHECKED' && !mayApprove && <p className="text-sm text-muted">{t('waitsForCheck')}</p>}
          {mayApprove && <ApproveLender lenderId={l.id} version={l.version} />}
          {can(a, 'lenders.manage') && (
            <div className="grid gap-4 sm:grid-cols-2">
              <LenderWarning lenderId={l.id} version={l.version} on={l.doNotTakeOver} reason={l.doNotTakeOverReason} />
              <LenderStatus lenderId={l.id} version={l.version} status={l.status} />
            </div>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('accounts.title')} />
        <CardBody className="space-y-4">
          {accounts.length === 0 && <p className="text-sm text-muted">{t('accounts.none')}</p>}
          <ul className="divide-y divide-line">
            {accounts.map((x) => (
              <li key={x.id} className="space-y-2 py-3">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{x.holderName}</span>
                  <span className="font-mono tabular-nums">{x.masked}</span>
                  {x.bankName && <span className="text-sm text-muted">{x.bankName} · {x.ifsc}</span>}
                  <Badge tone={x.retired ? 'neutral' : x.verified ? 'ok' : 'warn'}>{x.retired ? t('accounts.retired') : x.verified ? t('accounts.verified') : t('accounts.unverified')}</Badge>
                </p>
                {!x.retired && !x.verified && can(a, 'lenderAccounts.verify') && x.recordedBy !== a.staffId && <VerifyAccount lenderId={l.id} accountId={x.id} />}
                {!x.retired && !x.verified && x.recordedBy === a.staffId && <p className="text-sm text-muted">{t('accounts.otherVerifies')}</p>}
                {!x.retired && can(a, 'lenderAccounts.record') && <RetireAccount lenderId={l.id} accountId={x.id} />}
              </li>
            ))}
          </ul>
          {can(a, 'lenderAccounts.record') && l.status !== 'INACTIVE' && (
            <div className="space-y-2 border-t border-line pt-4">
              <h3 className="font-semibold">{t('accounts.addTitle')}</h3>
              <RecordAccountForm lenderId={l.id} />
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
