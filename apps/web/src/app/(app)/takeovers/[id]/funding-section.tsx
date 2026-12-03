// Owner: Stage 5 track D (slot on /takeovers/[id]). Funded takeover: the new lender, what it repaid, the commitment, and the
// gold's delivery to the new lender (started here by whoever holds the lot; the receiver confirms on the hand-over screen).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR, todayIST } from '@mmgc/domain';
import { can, type Actor } from '@mmgc/platform';
import { fundingState } from '@mmgc/takeovers';
import { Badge, Card, CardBody, CardHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { Commitment, DecideLate, Delivery, RefundExcess, Repayment, StartFunding, UploadFundingProof } from '../_d/views';

export async function FundingSection({ actor, takeoverId }: { actor: Actor; takeoverId: string }) {
  const s = await fundingState(getDb(), actor, takeoverId);
  const f = s.funding;
  const mayStart = s.enabled && !f && s.moneyAtRiskPaise !== null && ['PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED'].includes(s.status) && can(actor, 'takeoverFunding.manage', { branchId: s.branchId });
  if (!f && !mayStart) return null;
  const t = await getTranslations('takeoverFunding');
  const today = todayIST();
  const opts = (r: { id: string; name: string }[]) => r.map((x) => ({ value: x.id, label: x.name }));
  const manage = can(actor, 'takeoverFunding.manage', { branchId: s.branchId });
  const settled = f && ['REPAID', 'CONVERTED_TO_LOAN', 'IN_RECOVERY'].includes(f.status);
  return (
    <Card>
      <CardHeader title={t('title')} />
      <CardBody className="space-y-4 text-sm">
        {!f && <StartFunding takeoverId={takeoverId} lenders={opts(s.newLenders)} today={today} />}
        {f && (
          <>
            <p className="flex flex-wrap items-center gap-2">
              {t('summary', { lender: f.lender, expected: formatINR(f.expectedPaise), on: f.expectedOn, repaid: formatINR(f.repaidPaise) })}
              <Badge tone={f.status === 'LATE' ? 'danger' : f.status === 'REPAID' ? 'ok' : 'neutral'}>{t(`status.${f.status}`)}</Badge>
            </p>
            <p className="text-muted">{t('charge', { charge: formatINR(f.chargePaise), gst: formatINR(f.gstPaise) })}</p>
            {f.repayments.length > 0 && (
              <ul className="space-y-1">{f.repayments.map((r) => <li key={r.id}>{t('repaymentLine', { amount: formatINR(r.amountPaise), mode: r.mode, utr: r.utr, date: r.businessDate })}{r.isFinal ? ` · ${t('final')}` : ''}</li>)}</ul>
            )}
            {f.excessPaise > 0n && (f.excessRefund
              ? <p>{t('excessRefund', { amount: formatINR(f.excessPaise), ref: f.excessRefund.ref })} <Link className="underline" href="/approvals">{t('openRequest')}</Link></p>
              : can(actor, 'takeoverFunding.repayment.record', { branchId: s.branchId }) && can(actor, 'credit.refund.request', { branchId: s.branchId })
                ? <RefundExcess takeoverId={takeoverId} fundingId={f.id} amount={formatINR(f.excessPaise)} />
                : <p>{t('excessHeld', { amount: formatINR(f.excessPaise) })}</p>)}
            {!f.commitmentFiled && manage && <Commitment takeoverId={takeoverId} fundingId={f.id} docs={opts(s.documents)} />}
            {!settled && can(actor, 'takeoverFunding.repayment.record', { branchId: s.branchId }) && (
              <div className="space-y-3">
              <Repayment takeoverId={takeoverId} fundingId={f.id} banks={opts(s.bankAccounts)} docs={opts(s.documents.filter((d) => d.type === 'PAYMENT_PROOF'))} today={today} />
              <UploadFundingProof fundingId={f.id} />
              </div>
            )}
            {f.status === 'LATE' && manage && <DecideLate takeoverId={takeoverId} fundingId={f.id} />}
            {f.handedOver ? <p>{t('delivered')}</p>
              : f.pendingHandoverRef ? <p>{t('deliveryPending', { ref: f.pendingHandoverRef })} <Link className="underline" href="/custody/handovers">{t('openHandovers')}</Link></p>
              : s.actorHoldsLot || can(actor, 'custody.handover.give', { branchId: s.branchId }) ? <Delivery takeoverId={takeoverId} fundingId={f.id} receivers={opts(s.receivers)} /> : null}
          </>
        )}
      </CardBody>
    </Card>
  );
}
