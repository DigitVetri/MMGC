// Owner: 3b track C. Start the RETURN_TO_CUSTOMER hand-over (Stage 4 custody; the giver photographs in front of the
// customer, a witness receives it on their own phone — weighs in grams with 3 decimals and photographs — and the lot is
// released only then). Frozen lots are refused; pledged-out lots wait for the Banker.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatGrams } from '@mmgc/domain';
import { handbackView, openPhotoCheck, type HandbackView, type PhotoCheck } from '@mmgc/lending';
import { DomainError, can } from '@mmgc/platform';
import { Alert, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { HandbackForm } from './handback-form';
import { PhotoCheckForm, ReviewPhotoCheckForm } from './photo-forms';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser({ permission: 'custody.handover.give' });
  const t = await getTranslations('closing');
  let view: HandbackView | null = null;
  let problem: string | null = null;
  try {
    view = await handbackView(getDb(), user.actor, id);
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    problem = e.message;
  }
  if (!view) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <PageHeader title={t('handbackTitle')} subtitle={t('handback.notAvailable')} />
        <Alert tone="warn">{problem}</Alert>
        {/* Final review P-M10: a way out of the dead end. */}
        <Link href={`/loans/${id}`} className="inline-flex min-h-11 items-center text-sm font-medium underline">{t('handback.backToLoan')}</Link>
      </div>
    );
  }
  const r = view.readiness;
  const photo: PhotoCheck | null = view.lot ? await openPhotoCheck(getDb(), view.lot.id) : null;
  const tp = await getTranslations('ai.photos');
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('handbackTitle')} subtitle={t('quote.loanLine', { subHead: view.loan.subHead, customer: view.loan.customerName, cid: view.loan.customerCid })} />
      <p className="text-sm text-muted">{t('handback.intro')}</p>
      {view.lot && (
        <section aria-labelledby="hb-lot-h" className="space-y-2 rounded-xl border border-line bg-surface p-4">
          <h2 id="hb-lot-h" className="font-semibold">{t('handback.lot', { lotNo: view.lot.lotNo })}</h2>
          <p className="text-sm tabular-nums">{t('handback.reference', { gross: formatGrams(view.lot.referenceGrossMg), net: formatGrams(view.lot.referenceNetMg) })}</p>
          {r.kind === 'WHOLE_LOT' && <p className="text-sm">{t('handback.wholeLot')}</p>}
          {r.kind === 'JEWELS' && (
            <>
              <p className="text-sm">{t('handback.jewels', { ref: r.requestRef })}</p>
              <ul className="list-disc pl-5 text-sm tabular-nums">
                {r.jewels.map((j) => <li key={j.id}>{j.lineNo}. {j.description} — {formatGrams(j.netMg)} net, {formatGrams(j.grossMg)} gross</li>)}
              </ul>
            </>
          )}
          {r.kind === 'WAITING' && <Alert tone="warn">{t(`handback.waiting.${r.reason}`, { ref: r.handoverRef ?? '' })}</Alert>}
        </section>
      )}
      {!view.lot && <Alert tone="warn">{t('handback.waiting.NOT_A_LOAN_LOT')}</Alert>}
      {r.kind !== 'WAITING' && (
        <section aria-labelledby="hb-photo-h" className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 id="hb-photo-h" className="font-semibold">{tp('title')}</h2>
          <p className="text-sm text-muted">{tp('intro')}</p>
          {photo && (
            <Alert tone={photo.status === 'PASS' || photo.status === 'CLEARED' ? 'ok' : photo.status === 'NEEDS_REASON' ? 'warn' : 'danger'}>
              {tp(`status_${photo.status}`, { pct: photo.matchPct ?? '—' })}{photo.note ? ` · ${photo.note}` : ''}
            </Alert>
          )}
          {photo?.status === 'HELD' && can(user.actor, 'photos.review', { branchId: photo.branchId }) && photo.checkedBy !== user.actor.staffId && <ReviewPhotoCheckForm checkId={photo.id} />}
          {photo?.status !== 'HELD' && <PhotoCheckForm loanId={view.loan.id} />}
        </section>
      )}
      {r.kind !== 'WAITING' && (
        <section aria-labelledby="hb-form-h" className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 id="hb-form-h" className="font-semibold">{t('handback.submit')}</h2>
          <HandbackForm loanId={view.loan.id} witnesses={view.witnesses} needsPhotoReason={photo?.status === 'NEEDS_REASON'} />
        </section>
      )}
      <Link href={`/loans/${view.loan.id}`} className="inline-flex min-h-11 items-center text-sm font-medium underline">{t('done.backToLoan')}</Link>
    </div>
  );
}
