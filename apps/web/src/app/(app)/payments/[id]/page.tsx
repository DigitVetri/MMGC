// Owner: 3b track A. One receipt: split, balance after, receipt PDF, wa.me message; the reversal (ask, apply, withdraw).
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { whatsAppLink, getDocumentContact } from '@mmgc/kyc';
import { paymentDetail } from '@mmgc/lending';
import { can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, Field, Money, PageHeader, Textarea, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { documentFileUrl } from '@/server/documents';
import { requireUser } from '@/server/session';
import { ActionForm } from '../_components/action-form';
import { applyReversalAction, regenerateReceiptAction, requestReversalAction } from '../actions';
import { WithdrawApprovalForm } from '../../approvals/withdraw-approval-form';

const LINK = 'inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-2';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser({ permission: 'loans.view' });
  const t = await getTranslations('payments');
  const format = await getFormatter();
  const db = getDb();
  const p = await paymentDetail(db, user.actor, id);
  if (!p) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <PageHeader title={t('detailTitle')} />
        <Alert tone="danger">{t('detail.notFound')}</Alert>
        {can(user.actor, 'payments.post') && <Link href="/payments" className={buttonClass('secondary')}>{t('detail.back')}</Link>}
      </div>
    );
  }
  const date = format.dateTime(new Date(`${p.businessDate}T00:00:00+05:30`), { dateStyle: 'medium' });
  // The wa.me receipt message in the customer's language (messages; an MD template key for it is requested from the
  // controller — see the track report). No personal data beyond what the customer already has.
  let waHref: string | null = null;
  try {
    const contact = await getDocumentContact(db, user.actor, p.customerCid);
    if (contact.whatsappPhone) {
      // Final review P-M18: the loan's own type, and the date in the customer's language (Tamil month names for Tamil).
      const ta = contact.preferredLanguage === 'ta';
      const customerDate = new Intl.DateTimeFormat(ta ? 'ta-IN' : 'en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' })
        .format(new Date(`${p.businessDate}T00:00:00+05:30`));
      const text = t(ta ? 'wa.ta' : 'wa.en', {
        name: contact.fullName, amount: formatINR(p.amountPaise, { paise: 'auto' }), loan: p.subHead, date: customerDate, receipt: p.receiptNo,
        type: p.loanType ?? 'OTHER',
      });
      waHref = whatsAppLink(contact.whatsappPhone, text);
    }
  } catch {
    waHref = null;
  }
  const rows: [string, bigint][] = ([
    [t('buckets.INTEREST'), p.interestPaise], [t('buckets.PENAL'), p.penalPaise], [t('buckets.FEES'), p.feesPaise],
    [t('buckets.PRINCIPAL'), p.principalPaise], [p.excessHandling === 'REFUND' ? t('detail.excessRefund') : t('detail.excessCredit'), p.excessPaise],
  ] as [string, bigint][]).filter(([, v]) => v > 0n);
  const mayRequestReversal = !p.reversed && !p.reversalRequest && can(user.actor, 'payments.reverse.request');
  const approvedReversal = !p.reversed && p.reversalRequest && p.reversalRequest.status === 'COMPLETED';
  // Final review P-M4: applying (or withdrawing) the approved reversal is for its raiser or a payments.reverse.request holder.
  const mayApplyReversal = Boolean(approvedReversal)
    && (p.reversalRequest!.raisedBy === user.actor.staffId || can(user.actor, 'payments.reverse.request'));
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader
        title={t('detail.heading', { receipt: p.receiptNo })}
        subtitle={`${p.customerName} · ${p.customerCid} · ${t('detail.loan', { loan: p.subHead })}`}
        actions={<Link href={`/loans/${p.loanId}`} className={buttonClass('secondary')}>{t('detail.openLoan')}</Link>}
      />
      {p.reversed && <Alert tone="danger">{t('detail.reversed')}</Alert>}
      <Card>
        <CardHeader title={t('detail.amountTitle')} />
        <CardBody className="space-y-3">
          <p className="text-2xl font-semibold tabular-nums"><Money paise={p.amountPaise} /></p>
          <dl className="grid gap-x-6 gap-y-2 text-sm tabular-nums sm:grid-cols-2">
            <div><dt className="text-muted">{t('detail.date')}</dt><dd>{date}</dd></div>
            <div><dt className="text-muted">{t('detail.mode')}</dt><dd>{t(`modes.${p.mode}`)}</dd></div>
            <div><dt className="text-muted">{t('detail.reference')}</dt><dd>{p.reference ?? '—'}</dd></div>
            <div><dt className="text-muted">{t('detail.receivedBy')}</dt><dd>{p.receivedByName}</dd></div>
          </dl>
          <h3 className="pt-2 font-semibold">{t('detail.splitTitle')}</h3>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm tabular-nums">
            {rows.map(([label, v]) => (
              <div key={label} className="contents"><dt>{label}</dt><dd className="text-right"><Money paise={v} /></dd></div>
            ))}
          </dl>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('receipt.title')} />
        <CardBody className="flex flex-wrap items-center gap-3">
          {p.receiptDocumentId ? (
            <a href={documentFileUrl(p.receiptDocumentId, user.actor.staffId, { download: true })} className={buttonClass('primary')}>{t('receipt.download')}</a>
          ) : (
            <>
              <Badge tone="warn">{t('receipt.preparing')}</Badge>
              {p.receiptJobId && can(user.actor, 'payments.post') && (
                <ActionForm action={regenerateReceiptAction} submitLabel={t('receipt.prepareNow')} variant="secondary" hidden={{ jobId: p.receiptJobId, paymentId: p.paymentId }} />
              )}
            </>
          )}
          {waHref
            ? <a href={waHref} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary')}>{t('receipt.whatsapp')}</a>
            : <span className="text-sm text-muted">{t('receipt.noWhatsapp')}</span>}
        </CardBody>
      </Card>
      {(mayRequestReversal || p.reversalRequest) && !p.reversed && (
        <Card>
          <CardHeader title={t('reversal.title')} />
          <CardBody className="space-y-3">
            {p.reversalRequest && !approvedReversal && <Alert tone="info">{t('reversal.waiting', { ref: p.reversalRequest.ref })}</Alert>}
            {approvedReversal && !mayApplyReversal && <Alert tone="info">{t('reversal.approvedOther', { ref: p.reversalRequest!.ref })}</Alert>}
            {mayApplyReversal && (
              <>
                <ActionForm action={applyReversalAction} submitLabel={t('reversal.apply')} confirm={{ confirmLabel: t('reversal.applyConfirm') }} variant="danger"
                  hidden={{ requestId: p.reversalRequest!.id, paymentId: p.paymentId }} />
                {/* Final review P-I3: a reversal that can no longer be applied is withdrawn here. */}
                <WithdrawApprovalForm requestId={p.reversalRequest!.id} refText={p.reversalRequest!.ref} back={`/payments/${p.paymentId}`} />
              </>
            )}
            {mayRequestReversal && (
              <ActionForm action={requestReversalAction} submitLabel={t('reversal.request')} variant="secondary" hidden={{ paymentId: p.paymentId }}>
                <p className="text-sm text-muted">{t('reversal.desc')}</p>
                <Field label={t('reversal.reason')} htmlFor="rev-reason"><Textarea id="rev-reason" name="reason" required /></Field>
              </ActionForm>
            )}
          </CardBody>
        </Card>
      )}
      {/* Final review P-M5: the receipts list is for payments.post holders; others go back to the loan (header link). */}
      {can(user.actor, 'payments.post') && <Link href="/payments" className={LINK}>{t('detail.back')}</Link>}
    </div>
  );
}
