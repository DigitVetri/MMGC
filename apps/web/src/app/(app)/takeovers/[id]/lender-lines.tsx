// Owner: Stage 5 track A (slot on /takeovers/[id]; signature fixed by the contract). The lender loans with their receipt
// photos (view, upload — read by the AI when allowed — and confirm every figure), the estimate (gold value against the
// money to be paid, eligibility per scheme, money at risk, MMGC's balances — show only) and submit / resubmit / cancel.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { eq, requests } from '@mmgc/db';
import { formatBps, formatGrams, formatINR } from '@mmgc/domain';
import { SettingNotSetError, can, getRequiredSetting, type Actor } from '@mmgc/platform';
import { estimateTakeover, getTakeover, listLenders, readReceiptWithAi } from '@mmgc/takeovers';
import { Alert, Badge, Card, CardBody, CardHeader } from '@mmgc/ui';
import { ReceiptUpload } from '@/components/takeover-forms';
import { getDb } from '@/server/db';
import { dayText } from '../../loans/new/emi/emi-format';
import { AddLineForm, ConfirmReceiptForm, RemoveLineForm, SubmitPanel, type SuggestionView } from '../_a/views';

const grams = (mg: number | null) => (mg === null ? null : (mg / 1000).toString());
const rupees = (p: bigint | null) => (p === null ? null : (Number(p) / 100).toString());

export async function LenderLines({ actor, takeoverId }: { actor: Actor; takeoverId: string }) {
  const t = await getTranslations('takeovers');
  const db = getDb();
  const tk = await getTakeover(db, actor, takeoverId);
  const draft = tk.status === 'DRAFT';
  const mayEdit = draft && can(actor, 'takeover.raise', { branchId: tk.branchId }) && (tk.raisedBy === actor.staffId || actor.roles.includes('OH') || actor.roles.includes('MD'));
  const [estimate, lenders, aiAllowed, req] = await Promise.all([
    estimateTakeover(db, actor, takeoverId),
    mayEdit ? listLenders(db, actor, {}) : Promise.resolve([]),
    getRequiredSetting(db, 'takeover.aiReadReceipts').catch((e: unknown) => { if (e instanceof SettingNotSetError) return false; throw e; }),
    tk.requestId ? db.select({ status: requests.status, ref: requests.ref }).from(requests).where(eq(requests.id, tk.requestId)).then((r) => r[0] ?? null) : Promise.resolve(null),
  ]);
  const suggestions = new Map<string, SuggestionView>();
  for (const l of tk.lines) for (const r of l.receipts) {
    if (r.source === 'AI' && !r.confirmed) {
      const s = await readReceiptWithAi(db, actor, { receiptId: r.id });
      if ('fields' in s) {
        const f = s.fields;
        const label: Record<string, string> = {
          lenderName: t('line.lender'), lenderLoanNo: t('line.loanNo'), loanDate: t('line.loanDate'), grossMg: t('line.gross'), netMg: t('line.net'),
          itemCount: t('line.items'), closingPaise: t('line.closing'),
        };
        suggestions.set(r.id, {
          low: s.lowConfidence.map((k) => label[k] ?? k),
          fields: Object.fromEntries(Object.entries({
            lenderLoanNo: f.lenderLoanNo, loanDate: f.loanDate, grossGrams: grams(f.grossMg as number | null), netGrams: grams(f.netMg as number | null),
            itemCount: f.itemCount === null ? null : String(f.itemCount), closingRupees: f.closingPaise === null ? null : rupees(BigInt(f.closingPaise as string)),
          }).filter(([, v]) => v !== null)) as Record<string, string>,
        });
      }
    }
  }
  const e = estimate.estimate;
  return (
    <>
      <Card>
        <CardHeader title={t('line.title')} />
        <CardBody className="space-y-4">
          {req && <p className="text-sm">{t('line.request', { ref: req.ref })} <Badge tone={req.status === 'RETURNED' ? 'warn' : 'navy'}>{t(`requestStatus.${req.status}`)}</Badge></p>}
          {tk.lines.length === 0 && <p className="text-sm text-muted">{t('line.none')}</p>}
          {tk.lines.map((l) => (
            <section key={l.id} className="space-y-3 rounded-lg border border-line p-3" aria-label={t('line.heading', { n: l.lineNo, lender: l.lenderName })}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{t('line.heading', { n: l.lineNo, lender: l.lenderName })}</h3>
                <span className="flex gap-2">
                  {l.approved === true && <Badge tone="ok">{t('line.approved')}</Badge>}
                  {l.approved === false && <Badge tone="danger">{t('line.rejected')}</Badge>}
                  {l.paidPaise !== null && <Badge tone="ok">{t('line.paid', { amount: formatINR(l.paidPaise) })}</Badge>}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
                <dt className="text-muted">{t('line.loanNo')}</dt><dd className="font-mono">{l.lenderLoanNo ?? '—'}</dd>
                <dt className="text-muted">{t('line.loanDate')}</dt><dd>{l.loanDate ? dayText(l.loanDate) : '—'}</dd>
                <dt className="text-muted">{t('line.gross')}</dt><dd className="tabular-nums">{l.grossMg === null ? '—' : formatGrams(l.grossMg)}</dd>
                <dt className="text-muted">{t('line.items')}</dt><dd className="tabular-nums">{l.itemCount ?? '—'}</dd>
                <dt className="text-muted">{t('line.closing')}</dt><dd className="tabular-nums">{l.closingPaise === null ? '—' : formatINR(l.closingPaise)}</dd>
                <dt className="text-muted">{t('line.charges')}</dt><dd className="tabular-nums">{formatINR(l.lenderChargesPaise + l.bufferPaise)}</dd>
                <dt className="text-muted">{t('line.rate')}</dt><dd className="tabular-nums">{l.rateBpsPerMonth === null ? '—' : t('line.ratePerMonth', { rate: formatBps(l.rateBpsPerMonth) })}</dd>
              </dl>
              {l.receipts.length > 0 && (
                <ul className="space-y-3">
                  {l.receipts.map((r, i) => (
                    <li key={r.id} className="space-y-2">
                      <p className="flex flex-wrap items-center gap-2 text-sm">
                        <Link className="underline" href={`/takeovers/${tk.id}/receipt/${r.documentId}`} target="_blank">{t('receipts.view', { n: i + 1 })}</Link>
                        <Badge tone={r.source === 'AI' ? 'gold' : 'neutral'}>{t(`receipts.source.${r.source}`)}</Badge>
                        <Badge tone={r.confirmed ? 'ok' : 'warn'}>{r.confirmed ? t('receipts.confirmed') : t('receipts.toConfirm')}</Badge>
                      </p>
                      {mayEdit && !r.confirmed && <ConfirmReceiptForm takeoverId={tk.id} receiptId={r.id} suggestion={suggestions.get(r.id) ?? null} />}
                    </li>
                  ))}
                </ul>
              )}
              {mayEdit && <ReceiptUpload lenderLoanId={l.id} aiAllowed={aiAllowed === true} inputId={`rcpt-${l.lineNo}`} />}
              {mayEdit && l.receipts.length === 0 && <RemoveLineForm takeoverId={tk.id} lenderLoanId={l.id} lineNo={l.lineNo} />}
            </section>
          ))}
        </CardBody>
      </Card>
      {mayEdit && (
        <Card>
          <CardHeader title={t('line.addTitle')} />
          <CardBody>
            <p className="mb-3 text-sm text-muted">{t('line.addHint')} <Link className="underline" href="/lenders">{t('line.newLender')}</Link></p>
            <AddLineForm takeoverId={tk.id} lenders={lenders.filter((l) => l.isSource && l.status !== 'INACTIVE').map((l) => ({
              value: l.id, label: [l.name, l.branchName, l.town].filter(Boolean).join(', '), warning: l.doNotTakeOver ? l.doNotTakeOverReason : null, unchecked: l.status === 'NEW_UNCHECKED',
            }))} />
          </CardBody>
        </Card>
      )}
      <Card>
        <CardHeader title={t('estimate.title')} />
        <CardBody className="space-y-3">
          {estimate.settingMissing && <Alert tone="warn">{estimate.settingMissing.message}</Alert>}
          {!e && !estimate.settingMissing && <p className="text-sm text-muted">{t('estimate.needFigures')}</p>}
          {e && (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
              <dt className="text-muted">{t('estimate.receiptGross')}</dt><dd className="tabular-nums">{formatGrams(e.receiptGrossMg)}</dd>
              <dt className="text-muted">{t('estimate.countedNet')}</dt><dd className="tabular-nums">{formatGrams(e.countedNetMg)}</dd>
              <dt className="text-muted">{t('estimate.purity')}</dt><dd className="tabular-nums">{e.purityPpt}</dd>
              <dt className="text-muted">{t('estimate.value')}</dt><dd className="tabular-nums">{formatINR(e.valuation.metalValuePaise)}</dd>
              <dt className="text-muted">{t('estimate.payment')}</dt><dd className="tabular-nums">{formatINR(e.paymentPaise)}</dd>
              <dt className="text-muted">{t('estimate.cover')}</dt>
              <dd className="tabular-nums">{e.coverBps === null ? '—' : formatBps(e.coverBps)} <Badge tone={e.covers ? 'ok' : 'danger'}>{e.covers ? t('estimate.covers') : t('estimate.short')}</Badge></dd>
            </dl>
          )}
          {estimate.eligibility.length > 0 && (
            <div>
              <h3 className="mb-1 text-sm font-semibold">{t('estimate.schemes')}</h3>
              <ul className="divide-y divide-line text-sm">
                {estimate.eligibility.map((s) => (
                  <li key={`${s.schemeId}:${s.schemeVersion}`} className="flex min-h-11 items-center justify-between gap-2">
                    <span>{s.schemeName}</span>
                    <span className="tabular-nums">{s.eligiblePaise === null ? t('estimate.notEligible') : formatINR(s.eligiblePaise)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-sm text-muted">{t('estimate.moneyAtRisk', { amount: formatINR(estimate.moneyAtRiskPaise), usable: formatINR(estimate.funding.usablePaise) })}</p>
        </CardBody>
      </Card>
      {(mayEdit || tk.status !== 'DRAFT') && can(actor, 'takeover.raise', { branchId: tk.branchId }) && (
        <Card>
          <CardHeader title={t('submit.title')} />
          <CardBody>
            <SubmitPanel takeoverId={tk.id} version={tk.version} status={tk.status} returned={req?.status === 'RETURNED'}
              canCancel={can(actor, 'takeover.cancel', { branchId: tk.branchId })} />
          </CardBody>
        </Card>
      )}
    </>
  );
}
