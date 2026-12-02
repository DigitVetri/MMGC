// Owner: 3b track D. One gold purchase: progress, figures as signed, jewels, the consent (print → sign → photograph →
// a second person confirms), send for approval, documents, cancel.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatGrams, isUuid } from '@mmgc/domain';
import { getPurchaseDetail } from '@mmgc/lending';
import { can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { documentFileUrl } from '@/server/documents';
import { requireUser } from '@/server/session';
import { CancelPurchaseForm, ConfirmConsentForm, ConsentUploadForm, PrepareConsentFormButton, SubmitPurchaseForm } from '../forms';
import { STATUS_TONE } from '../purchase-list';
import { QuoteFigures } from '../quote-card';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  if (!isUuid(id) || !(['purchase.request', 'stock.view', 'purchase.approve'] as const).some((x) => can(user.actor, x))) notFound();
  const t = await getTranslations('purchase');
  const p = await getPurchaseDetail(getDb(), user.actor, id);
  // Contract (stage3b-contracts-a11y): an id that does not exist (or is outside the branch) shows an in-page message, not 404.
  if (!p) {
    return (
      <div className="mx-auto max-w-3xl space-y-5">
        <PageHeader title={t('detailTitle')} />
        <Alert tone="warn">{t('errors.notFound')}</Alert>
        <Link href="/purchases" className={buttonClass('secondary')}>{t('title')}</Link>
      </div>
    );
  }
  const format = await getFormatter();
  const day = (d: Date | null) => (d ? format.dateTime(d, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
  const mayAct = can(user.actor, 'purchase.request', { branchId: p.branchId });
  const me = user.actor.staffId;
  const steps: { done: boolean; text: string }[] = [
    { done: true, text: t('detail.started', { name: p.createdByName, date: day(p.createdAt) }) },
    { done: p.consentUploadedByName !== null, text: p.consentUploadedByName ? t('detail.consentUploaded', { name: p.consentUploadedByName }) : t('status.DRAFT') },
    { done: p.consentConfirmedByName !== null, text: p.consentConfirmedByName ? t('detail.consentConfirmed', { name: p.consentConfirmedByName }) : t('status.CONSENT_UPLOADED') },
    { done: p.request !== null, text: p.request ? t('detail.submitted', { ref: p.request.ref }) : t('status.CONSENT_CONFIRMED') },
    { done: p.status === 'COMPLETED', text: p.status === 'COMPLETED' ? t('detail.completed') : t('status.SUBMITTED') },
  ];
  const open = p.status !== 'COMPLETED' && p.status !== 'CANCELLED';
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title={`${t('detailTitle')} ${p.ref}`} subtitle={`${p.customer.name} · ${p.customer.cid}`} />
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={STATUS_TONE[p.status]}>{t(`status.${p.status}`)}</Badge>
        <span className="text-sm text-muted">{t(`source.${p.source}`)}{p.loan ? ` · ${t('detail.loan', { subHead: p.loan.subHead })}` : ''}{p.lotNo ? ` · ${t('detail.lot', { lot: p.lotNo })}` : ''}</span>
      </div>

      <Card>
        <CardHeader title={t('detail.timeline')} />
        <CardBody>
          {p.status === 'CANCELLED' ? <p className="text-sm">{t('detail.cancelled', { reason: p.cancelReason ?? '' })}</p> : (
            <ol className="space-y-2">
              {steps.map((s, i) => (
                <li key={i} className="flex items-start gap-2 text-sm">
                  <span aria-hidden className={s.done ? 'text-ok' : 'text-muted'}>{s.done ? '●' : '○'}</span>
                  <span className={s.done ? 'text-ink' : 'text-muted'}>{s.text}</span>
                </li>
              ))}
            </ol>
          )}
          {p.request && (
            <p className="mt-3 text-sm">
              <Link href={`/approvals?open=${encodeURIComponent(p.request.id)}`} className="inline-flex min-h-11 items-center text-accent underline sm:min-h-0">{t('detail.openRequest')}</Link>
            </p>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('detail.figures')} />
        <CardBody><QuoteFigures quote={p.quote} /></CardBody>
      </Card>

      <Card>
        <CardHeader title={t('detail.jewels')} />
        <CardBody>
          <ul className="space-y-2">
            {p.jewels.map((j) => (
              <li key={j.lineNo} className="flex flex-wrap justify-between gap-2 rounded-lg border border-line p-3 text-sm">
                <span className="text-ink">{j.lineNo}. {j.description} <span className="text-muted">({j.category})</span></span>
                <span className="tabular-nums text-muted">
                  {t('detail.gross')} {formatGrams(j.grossMg)} · {t('detail.stone')} {formatGrams(j.stoneMg)} · {t('detail.netCol')} {formatGrams(j.netMg)} · {t('detail.purity')} {j.purityPpt}
                </span>
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('consent.title')} />
        <CardBody className="space-y-4">
          <p className="text-sm text-muted">{t('consent.steps')}</p>
          <div className="flex flex-wrap items-center gap-3">
            {p.consentFormDocumentId
              ? <a href={documentFileUrl(p.consentFormDocumentId, me, { inline: true })} target="_blank" rel="noopener" className={buttonClass('secondary')}>{t('detail.consentForm')}</a>
              : open && <span className="text-sm text-muted" role="status">{t('detail.consentFormPending')}</span>}
            {!p.consentFormDocumentId && open && mayAct && <PrepareConsentFormButton purchaseId={p.id} />}
            {p.consent.documentId && (
              <a href={documentFileUrl(p.consent.documentId, me)} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-accent underline sm:min-h-0">{t('detail.signedPhoto')}</a>
            )}
          </div>
          {mayAct && (p.status === 'DRAFT' || p.status === 'CONSENT_UPLOADED') && (
            <ConsentUploadForm purchaseId={p.id} version={p.version} replace={p.status === 'CONSENT_UPLOADED'} />
          )}
          {mayAct && p.status === 'CONSENT_UPLOADED' && (
            <div className="space-y-2 border-t border-line pt-4">
              <p className="text-sm text-muted">{p.consent.uploadedBy === me ? t('consent.ownPhoto') : t('consent.confirmHint')}</p>
              {p.consent.uploadedBy !== me && <ConfirmConsentForm purchaseId={p.id} version={p.version} />}
            </div>
          )}
        </CardBody>
      </Card>

      {mayAct && p.status === 'CONSENT_CONFIRMED' && (
        <Card>
          <CardHeader title={t('submit.title')} />
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t('submit.hint')}</p>
            <SubmitPurchaseForm purchaseId={p.id} version={p.version} />
          </CardBody>
        </Card>
      )}

      {p.status === 'COMPLETED' && (
        <Card>
          <CardHeader title={t('detail.documents')} />
          <CardBody>
            {p.slipDocumentId
              ? <a href={documentFileUrl(p.slipDocumentId, me, { inline: true })} target="_blank" rel="noopener" className={buttonClass('secondary')}>{t('detail.slip')}</a>
              : <p className="text-sm text-muted" role="status">{t('detail.slipPending')}</p>}
          </CardBody>
        </Card>
      )}

      {/* A DRAFT (no signed photo yet) cannot be cancelled until the contract allows it (D report N-1). */}
      {mayAct && open && p.status !== 'DRAFT' && (
        <Card>
          <CardHeader title={t('cancel.title')} />
          <CardBody><CancelPurchaseForm purchaseId={p.id} version={p.version} /></CardBody>
        </Card>
      )}
    </div>
  );
}
