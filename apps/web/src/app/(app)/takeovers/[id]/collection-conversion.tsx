// Owner: Stage 5 track C (slot on /takeovers/[id]; signature fixed by the contract). After the lenders are paid: send the
// runner → the runner collects (weight + photo, compared at the collection tolerance) → re-appraisal (normal appraisal
// screen) → prepare the loan conversion → Accounts confirm (another person) → the loan; money at risk closes.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatGrams, formatINR } from '@mmgc/domain';
import { can, type Actor } from '@mmgc/platform';
import { collectionState } from '@mmgc/takeovers';
import { Alert, Badge, Card, CardBody, CardHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { CollectForm, ConfirmConversion, ConvertToLoan, SendRunner, StartReappraisal } from '../_c/views';

export async function CollectionConversion({ actor, takeoverId }: { actor: Actor; takeoverId: string }) {
  const s = await collectionState(getDb(), actor, takeoverId);
  if (!['PAID', 'COLLECTED', 'REAPPRAISED', 'CONVERTING', 'CLOSED'].includes(s.status)) return null;
  const t = await getTranslations('takeoverConversion');
  const mayConvert = can(actor, 'takeover.convert', { branchId: s.branchId });
  const opts = (r: { id: string; name: string }[]) => r.map((x) => ({ value: x.id, label: x.name }));
  return (
    <Card>
      <CardHeader title={t('title')} />
      <CardBody className="space-y-4">
        {s.status === 'PAID' && !s.collection && (mayConvert ? <SendRunner takeoverId={takeoverId} runners={opts(s.runners)} /> : <p className="text-sm text-muted">{t('waitRunner')}</p>)}
        {s.status === 'PAID' && s.collection && (
          s.collection.runnerStaffId === actor.staffId ? <CollectForm takeoverId={takeoverId} /> : <p className="text-sm">{t('runnerSent', { name: s.collection.runnerName ?? '' })}</p>
        )}
        {s.lot && (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            {t('lot', { lotNo: s.lot.lotNo, gross: formatGrams(s.lot.referenceGrossMg) })}
            <Link className="underline" href={`/custody/lots/${s.lot.id}`}>{t('openLot')}</Link>
            {s.lot.frozen && <Badge tone="danger">{t('frozenBadge')}</Badge>}
          </p>
        )}
        {s.lot?.frozen && <Alert tone="warn">{t('frozenHelp')}</Alert>}
        {s.status === 'COLLECTED' && !s.reappraisal && !s.lot?.frozen && mayConvert && <StartReappraisal takeoverId={takeoverId} appraisers={opts(s.appraisers)} />}
        {s.reappraisal && s.reappraisal.status === 'DRAFT' && (
          <p className="text-sm">{t('reappraisalOpen')} <Link className="underline" href={`/appraisals/${s.reappraisal.id}`}>{t('openAppraisal')}</Link></p>
        )}
        {s.reappraisal?.status === 'COMPLETED' && !s.pendingConversion && !s.loan && mayConvert && (
          <ConvertToLoan takeoverId={takeoverId} appraisalId={s.reappraisal.id} jewelIds={s.reappraisal.jewelIds}
            schemes={s.reappraisal.schemes.filter((x) => x.eligible).map((x) => ({ value: `${x.schemeId}:${x.schemeVersion}`, label: `${x.name} · ${t('upTo', { amount: formatINR(x.eligiblePaise) })}` }))} />
        )}
        {s.pendingConversion && (
          <div className="space-y-2 text-sm">
            <p>{t('pending', { amount: s.pendingConversion.amount })}</p>
            {can(actor, 'takeover.conversion.confirm', { branchId: s.branchId }) && s.pendingConversion.preparedBy !== actor.staffId
              ? <ConfirmConversion takeoverId={takeoverId} draftId={s.pendingConversion.id} />
              : <p className="text-xs text-muted">{t('otherConfirms')}</p>}
          </div>
        )}
        {s.loan && <p className="text-sm">{t('converted')} <Link className="font-mono underline" href={`/loans/${s.loan.id}`}>{s.loan.subHead}</Link></p>}
      </CardBody>
    </Card>
  );
}
