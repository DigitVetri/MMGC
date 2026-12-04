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
import { AcceptDifference, ApplyApproval, AskShortfall, BackOut, BackOutRepayment, CollectForm, ConfirmConversion, ConvertToLoan, ConvertToSale, HandBackGold, RecordLoss, SendRunner, StartReappraisal } from '../_c/views';

export async function CollectionConversion({ actor, takeoverId }: { actor: Actor; takeoverId: string }) {
  const s = await collectionState(getDb(), actor, takeoverId);
  if (!['PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED', 'CONVERTING', 'BACKED_OUT', 'IN_RECOVERY', 'CLOSED'].includes(s.status)) return null;
  const t = await getTranslations('takeoverConversion');
  const mayConvert = can(actor, 'takeover.convert', { branchId: s.branchId });
  const opts = (r: { id: string; name: string }[]) => r.map((x) => ({ value: x.id, label: x.name }));
  // The re-appraisal is done and some jewels are not converted yet (after a part conversion it is "used").
  const canConvertMore = !!s.reappraisal && (s.reappraisal.status === 'COMPLETED' || (s.reappraisal.status === 'USED' && s.reappraisal.jewels.some((j) => j.converted))) && s.reappraisal.jewelIds.length > 0;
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
        {canConvertMore && !s.pendingConversion && !s.loan && !s.sale && mayConvert && (
          <ConvertToSale takeoverId={takeoverId} appraisalId={s.reappraisal!.id} jewelIds={s.reappraisal!.jewelIds} />
        )}
        {s.sale && (
          <p className="text-sm">{t(s.sale.status === 'COMPLETED' ? 'sale.sold' : 'sale.inProgress')} <Link className="font-mono underline" href={`/purchases/${s.sale.id}`}>{s.sale.ref}</Link></p>
        )}
        {canConvertMore && !s.pendingConversion && !s.loan && !s.sale && mayConvert && (
          <ConvertToLoan takeoverId={takeoverId} appraisalId={s.reappraisal!.id} left={formatINR(s.leftPaise)}
            jewels={s.reappraisal!.jewels.filter((j) => !j.converted).map((j) => ({ id: j.id, label: `${j.description} · ${formatGrams(j.netMg)}` }))}
            schemes={s.reappraisal!.schemes.filter((x) => x.eligible).map((x) => ({ value: `${x.schemeId}:${x.schemeVersion}`, label: `${x.name} · ${t('upTo', { amount: formatINR(x.eligiblePaise) })}` }))} />
        )}
        {s.pendingConversion && (
          <div className="space-y-2 text-sm">
            <p>{t('pending', { amount: s.pendingConversion.amount })}</p>
            {can(actor, 'takeover.conversion.confirm', { branchId: s.branchId }) && s.pendingConversion.preparedBy !== actor.staffId
              ? <ConfirmConversion takeoverId={takeoverId} draftId={s.pendingConversion.id} />
              : <p className="text-xs text-muted">{t('otherConfirms')}</p>}
          </div>
        )}
        {s.loans.length > 0 && can(actor, 'topup.request', { branchId: s.branchId }) && (
          <p className="text-sm text-muted">{t('extraCash')}{' '}
            {s.loans.map((l, i) => <span key={l.id}>{i > 0 && ', '}<Link className="underline" href={`/loans/${l.id}/top-up`}>{t('topUp', { subHead: l.subHead })}</Link></span>)}
          </p>
        )}
        {s.loans.length > 0 && (
          <p className="text-sm">{t(s.loan ? 'converted' : 'partConverted', { left: formatINR(s.leftPaise) })}{' '}
            {s.loans.map((l, i) => <span key={l.id}>{i > 0 && ', '}<Link className="font-mono underline" href={`/loans/${l.id}`}>{l.subHead}</Link></span>)}
          </p>
        )}
        {s.lot?.frozen && mayConvert && !s.requests.some((r) => r.kind === 'COLLECTION_DIFFERENCE' && r.status !== 'REJECTED') && <AcceptDifference takeoverId={takeoverId} />}
        {s.reappraisal?.status === 'COMPLETED' && !s.loan && mayConvert && !s.requests.some((r) => r.kind === 'SHORTFALL' && r.status === 'PENDING') && (
          <details className="text-sm"><summary className="min-h-11 cursor-pointer py-2">{t('shortfall.open')}</summary><AskShortfall takeoverId={takeoverId} /></details>
        )}
        {s.requests.length > 0 && (
          <ul className="space-y-2 text-sm">
            {s.requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <Link className="font-mono underline" href={`/approvals?request=${r.id}`}>{r.ref}</Link>
                <span>{t(`req.${r.type === 'TAKEOVER_LOSS' ? 'LOSS' : r.kind ?? 'SHORTFALL'}`, { amount: formatINR(r.amountPaise) })}</span>
                <Badge tone={r.status === 'COMPLETED' ? 'ok' : r.status === 'PENDING' ? 'warn' : 'danger'}>{t(`reqStatus.${r.status === 'COMPLETED' || r.status === 'PENDING' ? r.status : 'OTHER'}`)}</Badge>
                {r.status === 'COMPLETED' && !r.applied && <ApplyApproval takeoverId={takeoverId} requestId={r.id} type={r.type} />}
              </li>
            ))}
          </ul>
        )}
        {s.backOut && (
          <Alert tone="warn">{t('backOut.due', { total: formatINR(s.backOut.totalPaise), paid: formatINR(s.backOut.paidPaise), interest: formatINR(s.backOut.interestPaise), days: s.backOut.days, charges: formatINR(s.backOut.chargesPaise) })}</Alert>
        )}
        {s.backOut && !s.backOutRepaid && can(actor, 'takeover.backOut', { branchId: s.branchId }) && (
          <BackOutRepayment takeoverId={takeoverId} totalPaise={s.backOut.totalPaise.toString()} label={formatINR(s.backOut.totalPaise)} banks={s.repayBanks.map((b) => ({ value: b.id, label: b.name }))} proofs={s.repayProofs.map((d) => ({ value: d.id, label: d.name }))} />
        )}
        {s.backOutRepaid && s.lot && (
          <Alert tone="info">{t('backOut.repaidGoldBack')} <Link className="underline" href={`/custody/lots/${s.lot.id}`}>{s.lot.lotNo}</Link></Alert>
        )}
        {s.backOutRepaid && s.lot && s.witnesses.length > 0 && can(actor, 'custody.handover.give', { branchId: s.branchId }) && <HandBackGold takeoverId={takeoverId} witnesses={s.witnesses} />}
        {(can(actor, 'takeover.backOut', { branchId: s.branchId }) && ['PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED'].includes(s.status)) || (s.moneyAtRiskOpen && can(actor, 'takeover.loss.request', { branchId: s.branchId })) ? (
          <details className="text-sm">
            <summary className="min-h-11 cursor-pointer py-2">{t('problems')}</summary>
            <div className="flex flex-wrap gap-6 pt-2">
              {can(actor, 'takeover.backOut', { branchId: s.branchId }) && ['PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED'].includes(s.status) && <BackOut takeoverId={takeoverId} />}
              {s.moneyAtRiskOpen && can(actor, 'takeover.loss.request', { branchId: s.branchId }) && !s.requests.some((r) => r.type === 'TAKEOVER_LOSS' && r.status === 'PENDING') && <RecordLoss takeoverId={takeoverId} />}
            </div>
          </details>
        ) : null}
      </CardBody>
    </Card>
  );
}
