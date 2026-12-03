// Stage 7 · B: one pledge — its terms and requests, where each lot is, the institution's receipt (photo beside the
// fields), the money in, the interest owed (accrued daily), the release and the gold coming back. Each step shows only to
// the person who takes it; the services check every rule again.
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getAiProvider } from '@mmgc/ai';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { getPledge, istToday } from '@mmgc/funding';
import { can, getSetting } from '@mmgc/platform';
import { Alert, Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import {
  AcceptGapForm, ApplyApprovalForm, ApplyReleaseForm, CancelPledgeForm, ConfirmReceiptForm, ConfirmReleasePaymentForm, HandoverForm, MoneyInForm, ReceiptForm,
  ReleasePaymentForm, RequestReleaseForm,
  AmountChangeForm, CancelChangeForm, ChangeStepForm, ComplaintForm, ComplaintStepForm, PartPaymentForm, PartReleaseForm,
  ConfirmInterestForm, ConfirmRenewalForm, DecideMarginCallForm, DuePlanForm, InterestPaymentForm, NoticeForm, RenewalForm, ResolveNoticeForm,
} from '../../pledge-forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const link = 'text-accent underline-offset-2 hover:underline';
const g = (mg: number) => (mg / 1000).toFixed(3);
const rupees = (p: bigint) => `${p / 100n}.${String(p % 100n).padStart(2, '0')}`;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'pledges.view' });
  const { id } = await params;
  const db = getDb();
  const d = await getPledge(db, user.actor, id);
  if (!d) notFound();
  const t = await getTranslations('funding');
  const p = d.pledge;
  const a = user.actor;
  const rule = ((await getSetting(db, 'custody.runnerLocation').catch(() => null)) as { whenUnavailable?: 'REFUSE' | 'ALLOW_WITH_REASON_AND_ALERT' } | null)?.whenUnavailable ?? null;
  const today = istToday();
  const aiRead = (await getSetting(db, 'pledging.operations')).aiReadReceipts && getAiProvider(db) !== null;
  const name = (sid: string | null | undefined) => (sid ? d.people[sid] ?? '' : '');
  const staff = d.staff.map((s) => ({ id: s.id, label: s.name }));
  const accounts = d.bankAccounts.map((b) => ({ id: b.id, label: b.name }));
  const toDeliver = d.lots.filter((l) => l.open && !l.deliveredAt && !l.pendingHandover).map((l) => ({ id: l.lotId, label: l.lotNo }));
  const toCollect = d.lots.filter((l) => l.open && l.deliveredAt && !l.pendingHandover).map((l) => ({ id: l.lotId, label: l.lotNo }));
  const allThere = d.lots.every((l) => l.deliveredAt);
  const mayCancel = (can(a, 'pledges.manage') || can(a, 'ipm.stop')) && ['DRAFT', 'APPROVED', 'DELIVERING'].includes(p.status) && !d.lots.some((l) => l.deliveredAt)
    && !(p.status === 'DRAFT' && (d.request?.status === 'PENDING' || d.request?.status === 'RETURNED'));
  const owedRupees = d.owedTodayPaise === null ? '0.00' : rupees(d.owedTodayPaise);
  const openChange = d.changes.find((c) => !c.confirmedAt && !c.cancelledAt) ?? null;
  const approvedAmountChanges = d.changes.filter((c) => c.kind === 'AMOUNT_CHANGE' && !c.confirmedAt && !c.cancelledAt && c.request?.status === 'COMPLETED')
    .map((c) => ({ id: c.id, label: t('pledge.changeOption', { amount: formatINR(c.newPrincipalPaise) }) }));
  const openRenewal = d.renewals.find((r) => !r.confirmedBy) ?? null;
  const lotNo = (id: string) => d.lots.find((l) => l.lotId === id)?.lotNo ?? '';
  const atInstitution = d.lots.filter((l) => l.open && l.deliveredAt && !l.freed).map((l) => ({ id: l.lotId, label: `${l.lotNo} · ${l.customerName ?? t('pledge.ownStock')}` }));
  const cameBack = d.lots.filter((l) => l.returnedAt).map((l) => ({ id: l.lotId, label: l.lotNo }));
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={p.ref} subtitle={t('pledge.subtitle', { member: `${d.member.name} (${d.member.ref})`, institution: `${d.institution.name} · ${d.institution.branchName}` })} />
      <div className="flex flex-wrap gap-2"><Badge tone={p.status === 'ACTIVE' ? 'ok' : 'warn'}>{t(`pledgeStatus.${p.status}`)}</Badge></div>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('pledge.terms')}</h2>
        <p className="text-sm">{t('pledge.amountLine', { amount: formatINR(p.amountPaise), tenure: p.tenureDays, rate: (p.rateBpsPerYear / 100).toFixed(2), source: t(`pledge.source_${p.rateSource}`), method: p.interestMethod })}</p>
        {p.rateReason && <p className="text-sm text-muted">{t('pledge.rateReasonLine', { reason: p.rateReason })}</p>}
        <p className="text-sm text-muted">{t('pledge.proposedBy', { name: name(p.proposedBy) })}</p>
        {d.request && <p className="text-sm"><Link className={link} href={`/approvals?open=${d.request.id}`}>{t('pledge.request', { ref: d.request.ref, status: t(`requestStatus.${d.request.status}`) })}</Link></p>}
        {d.releaseRequest && <p className="text-sm"><Link className={link} href={`/approvals?open=${d.releaseRequest.id}`}>{t('pledge.releaseRequest', { ref: d.releaseRequest.ref, status: t(`requestStatus.${d.releaseRequest.status}`) })}</Link></p>}
        {p.releaseForLoanId && <p className="text-sm"><Link className={link} href={`/loans/${p.releaseForLoanId}`}>{t('pledge.forClosing')}</Link></p>}
        {p.status === 'DRAFT' && d.request?.status === 'COMPLETED' && can(a, 'pledges.manage') && <ApplyApprovalForm pledgeId={p.id} />}
        {d.lapsed && <Alert tone="danger">{t('pledge.lapsed')}</Alert>}
      </section>

      <section className={card}>
        <h2 className="text-base font-semibold">{t('pledge.lotsTitle')}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <tbody className="divide-y divide-line">
              {d.lots.map((l) => (
                <tr key={l.lotId}>
                  <td className="px-2 py-2"><Link className={link} href={`/custody/lots/${l.lotId}`}>{l.lotNo}</Link></td>
                  <td className="px-2 py-2">{l.customerName ? t('pledge.lotCustomer', { name: l.customerName, subHead: l.subHead ?? '' }) : t('pledge.ownStock')}</td>
                  <td className="px-2 py-2 tabular-nums">{g(l.grossMg)} / {g(l.netMg)} g</td>
                  <td className="px-2 py-2">
                    {l.pendingHandover ? t('pledge.lotPending', { ref: l.pendingHandover.ref }) : l.returnedAt ? t('pledge.lotReturned') : l.deliveredAt ? t('pledge.lotDelivered') : t('pledge.lotWaiting')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(p.status === 'APPROVED' || p.status === 'DELIVERING') && !d.lapsed && toDeliver.length > 0 && can(a, 'custody.handover.give') && (
          <div className="space-y-2 border-t border-line pt-3">
            <h3 className="text-sm font-semibold">{t('pledge.deliverTitle')}</h3>
            <p className="text-xs text-muted">{t('pledge.deliverHint')}</p>
            <HandoverForm pledgeId={p.id} kind="deliver" lots={toDeliver} staff={staff} rule={rule} />
          </div>
        )}
        {p.status === 'RELEASING' && p.releaseConfirmedBy && toCollect.length > 0 && can(a, 'custody.handover.give') && (
          <div className="space-y-2 border-t border-line pt-3">
            <h3 className="text-sm font-semibold">{t('pledge.collectTitle')}</h3>
            <p className="text-xs text-muted">{t('pledge.collectHint')}</p>
            <HandoverForm pledgeId={p.id} kind="collect" lots={toCollect} staff={staff} rule={rule} />
          </div>
        )}
      </section>

      {(p.status === 'DELIVERING' && allThere) || p.receiptRecordedBy ? (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.receiptTitle')}</h2>
          {p.receiptRecordedBy && (
            <div className="space-y-1 text-sm">
              <p>{t('pledge.receiptLine', {
                no: p.institutionPledgeNo ?? '', date: p.receiptDate ?? '', amount: formatINR(p.receivedPaise ?? 0n), rate: ((p.receiptRateBpsPerYear ?? 0) / 100).toFixed(2),
                charges: formatINR(p.chargesPaise ?? 0n), due: p.dueDate ?? '',
              })}</p>
              <p className="text-muted">{t('pledge.receiptWeights', { gross: g(p.institutionGrossMg ?? 0), net: g(p.institutionNetMg ?? 0), ours: g(d.lots.reduce((s, l) => s + l.grossMg, 0)) })}</p>
              <p><a className={link} href={`/funding/files?pledge=${p.id}&kind=receipt`} target="_blank" rel="noreferrer">{t('pledge.viewReceipt')}</a></p>
              <p className="text-muted">{t('pledge.recordedBy', { name: name(p.receiptRecordedBy) })}{p.receiptConfirmedBy ? ` · ${t('pledge.confirmedBy', { name: name(p.receiptConfirmedBy) })}` : ''}</p>
              {p.gapAcceptedBy && <p className="text-muted">{t('pledge.gapAcceptedBy', { name: name(p.gapAcceptedBy) })}</p>}
            </div>
          )}
          {d.needsMd && <Alert tone="warn">{t('pledge.needsMd')}</Alert>}
          {d.needsMd && can(a, 'pledges.gap.accept') && <AcceptGapForm pledgeId={p.id} />}
          {p.status === 'DELIVERING' && !p.receiptConfirmedBy && can(a, 'pledges.manage') && <ReceiptForm pledgeId={p.id} memberName={d.member.name} ai={aiRead} />}
          {p.receiptRecordedBy && !p.receiptConfirmedBy && !d.needsMd && can(a, 'pledges.receipt.confirm') && <ConfirmReceiptForm pledgeId={p.id} />}
        </section>
      ) : null}

      {p.receiptConfirmedBy && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.moneyTitle')}</h2>
          {p.moneyInDate ? <p className="text-sm">{t('pledge.moneyLine', { date: p.moneyInDate })}</p>
            : can(a, 'pledges.money') && <MoneyInForm pledgeId={p.id} accounts={accounts} today={today} />}
        </section>
      )}

      {p.moneyInDate && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.interestTitle')}</h2>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-muted">{t('pledge.accrued')}</dt><dd className="tabular-nums">{formatINR(d.accruedPaise)}</dd></div>
            {d.owedTodayPaise !== null && <div><dt className="text-muted">{t('pledge.owedToday')}</dt><dd className="tabular-nums">{formatINR(d.owedTodayPaise)}</dd></div>}
          </dl>
        </section>
      )}

      {p.status === 'ACTIVE' && p.dueDate && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.dueTitle')}</h2>
          <p className="text-sm">{t('pledge.dueLine', { due: p.dueDate })}{d.workingDueDate && d.workingDueDate !== p.dueDate ? ` · ${t('pledge.workingDue', { date: d.workingDueDate })}` : ''}</p>
          <p className="text-sm">{t('pledge.plan')}: {p.duePlan ? t(`pledge.plan_${p.duePlan}`) : t('pledge.planNone')}{p.duePlanBy ? ` · ${t('pledge.planBy', { name: name(p.duePlanBy) })}` : ''}</p>
          {can(a, 'pledges.manage') && <DuePlanForm pledgeId={p.id} current={p.duePlan} />}
          {d.renewals.map((r) => (
            <p key={r.id} className="text-sm text-muted">
              {t('pledge.renewalLine', { from: r.oldDueDate, to: r.newDueDate, by: name(r.recordedBy) })}
              {r.confirmedBy ? ` · ${t('pledge.confirmedBy', { name: name(r.confirmedBy) })}` : ` · ${t('pledge.renewalWaiting')}`}
              {' · '}<a className={link} href={`/funding/files?pledge=${p.id}&kind=renewal&item=${r.id}`} target="_blank" rel="noreferrer">{t('pledge.viewRenewal')}</a>
            </p>
          ))}
          {openRenewal ? (can(a, 'pledges.receipt.confirm') && <ConfirmRenewalForm pledgeId={p.id} money={openRenewal.changeId ? { accounts, today } : undefined} />)
            : can(a, 'pledges.manage') && (
              <div className="space-y-2 border-t border-line pt-3">
                <h3 className="text-sm font-semibold">{t('pledge.renewTitle')}</h3>
                <RenewalForm pledgeId={p.id} minDate={p.dueDate} changes={approvedAmountChanges} />
              </div>
            )}
        </section>
      )}

      {p.status === 'ACTIVE' && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.changesTitle')}</h2>
          {d.principalPaise !== null && <p className="text-sm">{t('pledge.borrowedNow', { amount: formatINR(d.principalPaise) })}</p>}
          {d.changes.map((c) => (
            <div key={c.id} className="space-y-1 border-t border-line pt-2 text-sm">
              <p>
                {t(`pledge.change_${c.kind}`, { from: formatINR(c.oldPrincipalPaise), to: formatINR(c.newPrincipalPaise), lots: c.lotIds.map(lotNo).join(', ') })}
                {' · '}{c.confirmedAt ? t('pledge.changeDone', { date: c.effectiveDate ?? '' }) : c.cancelledAt ? t('pledge.changeCancelled') : c.request ? t('pledge.changeRequest', { ref: c.request.ref, status: c.request.status }) : ''}
              </p>
              <p className="text-muted">{c.reason}</p>
              {!c.confirmedAt && !c.cancelledAt && c.kind === 'PART_RELEASE' && c.request?.status === 'COMPLETED' && !c.paidBy && (
                <>
                  {can(a, 'pledges.manage') && <ChangeStepForm pledgeId={p.id} changeId={c.id} step="apply" />}
                  {can(a, 'pledges.money') && <PartPaymentForm pledgeId={p.id} changeId={c.id} accounts={accounts} today={today} />}
                </>
              )}
              {!c.confirmedAt && !c.cancelledAt && c.paidBy && (
                <p className="text-muted">{t('pledge.partPaidLine', { date: c.effectiveDate ?? '', ref: c.paymentRef ?? '', name: name(c.paidBy) })}</p>
              )}
              {!c.confirmedAt && !c.cancelledAt && c.paidBy && can(a, 'pledges.money') && c.paidBy !== a.staffId && <ChangeStepForm pledgeId={p.id} changeId={c.id} step="confirm" />}
              {!c.confirmedAt && !c.cancelledAt && !c.paidBy && c.request?.status !== 'PENDING' && can(a, 'pledges.manage') && <CancelChangeForm pledgeId={p.id} changeId={c.id} />}
            </div>
          ))}
          {!openChange && !d.releaseRequest && can(a, 'pledges.manage') && (
            <div className="grid gap-4 border-t border-line pt-3 lg:grid-cols-2">
              <div className="space-y-2"><h3 className="text-sm font-semibold">{t('pledge.amountChangeTitle')}</h3><p className="text-xs text-muted">{t('pledge.amountChangeHint')}</p><AmountChangeForm pledgeId={p.id} /></div>
              {atInstitution.length > 1 && <div className="space-y-2"><h3 className="text-sm font-semibold">{t('pledge.partReleaseTitle')}</h3><p className="text-xs text-muted">{t('pledge.partReleaseHint')}</p><PartReleaseForm pledgeId={p.id} lots={atInstitution} /></div>}
            </div>
          )}
        </section>
      )}

      {(cameBack.length > 0 || d.complaints.length > 0) && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.complaintsTitle')}</h2>
          {d.complaints.map((c) => (
            <div key={c.id} className="space-y-1 border-t border-line pt-2 text-sm">
              <p><strong>{lotNo(c.lotId)}</strong> · {t(`pledge.complaint_${c.kind}`)} · {t(`pledge.complaintStatus_${c.status}`)}</p>
              <p>{c.description}</p>
              <details><summary className="cursor-pointer text-accent">{t('pledge.complaintLetter')}</summary><p className="whitespace-pre-wrap text-muted">{c.letterText}</p></details>
              {c.resolution && <p className="text-muted">{t('pledge.resolvedLine', { text: c.resolution, name: name(c.resolvedBy) })}</p>}
              {c.status === 'LETTER_TO_APPROVE' && can(a, 'pledges.notice.decide') && c.raisedBy !== a.staffId && <ComplaintStepForm pledgeId={p.id} complaintId={c.id} step="approve" today={today} />}
              {c.status === 'LETTER_APPROVED' && can(a, 'pledges.manage') && <ComplaintStepForm pledgeId={p.id} complaintId={c.id} step="send" today={today} />}
              {c.status === 'SENT' && can(a, 'pledges.notice.decide') && <ComplaintStepForm pledgeId={p.id} complaintId={c.id} step="resolve" today={today} />}
            </div>
          ))}
          {cameBack.length > 0 && can(a, 'pledges.manage') && (
            <div className="space-y-2 border-t border-line pt-3"><p className="text-xs text-muted">{t('pledge.complaintHint')}</p><ComplaintForm pledgeId={p.id} lots={cameBack} /></div>
          )}
        </section>
      )}

      {p.moneyInDate && (d.interestPayments.length > 0 || ((p.status === 'ACTIVE' || p.status === 'RELEASING') && !p.releasePaidBy)) && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.interestPaidTitle')}</h2>
          <p className="text-sm">{t('pledge.interestPaidTotal', { amount: formatINR(d.interestPaidPaise) })}</p>
          {d.interestPayments.map((x) => (
            <p key={x.id} className="text-sm text-muted">
              {t('pledge.interestLine', { date: x.paidOn, amount: formatINR(x.amountPaise), ref: x.paymentRef, by: name(x.recordedBy) })}
              {x.confirmedBy ? ` · ${t('pledge.confirmedBy', { name: name(x.confirmedBy) })}` : ` · ${t('pledge.waitingConfirm')}`}
              {' · '}<a className={link} href={`/funding/files?pledge=${p.id}&kind=interest&item=${x.id}`} target="_blank" rel="noreferrer">{t('pledge.viewSlip2')}</a>
            </p>
          ))}
          {d.interestPayments.some((x) => !x.confirmedBy) ? (can(a, 'pledges.money') && <ConfirmInterestForm pledgeId={p.id} />)
            : (p.status === 'ACTIVE' || p.status === 'RELEASING') && !p.releasePaidBy && can(a, 'pledges.money') && <InterestPaymentForm pledgeId={p.id} accounts={accounts} today={today} />}
        </section>
      )}

      {(d.notices.length > 0 || ['DELIVERING', 'ACTIVE', 'RELEASING'].includes(p.status)) && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.noticesTitle')}</h2>
          {d.notices.map((n) => {
            const opts = ((n.options ?? []) as { option: string; costPaise: string; note: string | null }[]);
            return (
              <div key={n.id} className="space-y-1 rounded-lg border border-line p-3 text-sm">
                <p><Badge tone={n.status === 'RESOLVED' ? 'neutral' : 'warn'}>{t(`pledge.status_${n.status}`)}</Badge>{' '}
                  {t('pledge.noticeLine', { kind: t(`pledge.kind_${n.kind}`), date: n.receivedOn, summary: n.summary })}</p>
                {n.deadline && <p className="text-muted">{t('pledge.deadlineLine', { date: n.deadline, amount: formatINR(n.shortfallPaise ?? 0n) })}</p>}
                {opts.length > 0 && <ul className="list-inside list-disc text-muted">{opts.map((o) => <li key={o.option}>{t(`pledge.option_${o.option}`)} · {formatINR(BigInt(o.costPaise))}{o.note ? ` · ${o.note}` : ''}</li>)}</ul>}
                {n.chosenOption && <p>{t('pledge.chosen', { option: t(`pledge.option_${n.chosenOption}`), by: name(n.chosenBy), reason: n.choiceReason ?? '' })}</p>}
                {n.resolvedBy && <p className="text-muted">{t('pledge.resolvedLine', { by: name(n.resolvedBy), text: n.resolution ?? '' })}</p>}
                <p><a className={link} href={`/funding/files?pledge=${p.id}&kind=notice&item=${n.id}`} target="_blank" rel="noreferrer">{t('pledge.viewNotice')}</a></p>
                {n.kind === 'MARGIN_CALL' && n.status === 'OPEN' && can(a, 'pledges.notice.decide') && (
                  <DecideMarginCallForm pledgeId={p.id} noticeId={n.id} options={opts.map((o) => ({ id: o.option, label: `${t(`pledge.option_${o.option}`)} · ${formatINR(BigInt(o.costPaise))}` }))} />
                )}
                {n.status !== 'RESOLVED' && (n.kind === 'NOTICE' || n.status === 'DECIDED') && can(a, 'pledges.manage') && <ResolveNoticeForm pledgeId={p.id} noticeId={n.id} />}
              </div>
            );
          })}
          {['DELIVERING', 'ACTIVE', 'RELEASING'].includes(p.status) && can(a, 'pledges.manage') && <NoticeForm pledgeId={p.id} today={today} />}
        </section>
      )}

      {(p.status === 'ACTIVE' || p.status === 'RELEASING' || p.status === 'RELEASED') && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.releaseTitle')}</h2>
          {p.status === 'ACTIVE' && !d.releaseRequest && can(a, 'pledges.manage') && <RequestReleaseForm pledgeId={p.id} />}
          {p.status === 'ACTIVE' && d.releaseRequest?.status === 'COMPLETED' && can(a, 'pledges.manage') && <ApplyReleaseForm pledgeId={p.id} />}
          {p.releasePaidBy && (
            <div className="space-y-1 text-sm">
              <p>{t('pledge.paidLine', { date: p.releasePaidOn ?? '', interest: formatINR(p.releaseInterestPaise ?? 0n), ref: p.releasePaymentRef ?? '' })}</p>
              <p><a className={link} href={`/funding/files?pledge=${p.id}&kind=slip`} target="_blank" rel="noreferrer">{t('pledge.viewSlip')}</a></p>
              <p className="text-muted">{t('pledge.recordedBy', { name: name(p.releasePaidBy) })}{p.releaseConfirmedBy ? ` · ${t('pledge.confirmedBy', { name: name(p.releaseConfirmedBy) })}` : ''}</p>
            </div>
          )}
          {p.status === 'RELEASING' && !p.releasePaidBy && can(a, 'pledges.money') && <ReleasePaymentForm pledgeId={p.id} accounts={accounts} today={today} interestRupees={owedRupees} />}
          {p.status === 'RELEASING' && p.releasePaidBy && !p.releaseConfirmedBy && can(a, 'pledges.money') && <ConfirmReleasePaymentForm pledgeId={p.id} />}
        </section>
      )}

      {mayCancel && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('pledge.cancelTitle')}</h2>
          <CancelPledgeForm pledgeId={p.id} />
        </section>
      )}

      <section className={card}>
        <h2 className="text-base font-semibold">{t('pledge.eventsTitle')}</h2>
        <ul className="space-y-1 text-sm">
          {d.events.map((e, i) => (
            <li key={i} className="flex flex-wrap gap-2">
              <span className="tabular-nums text-muted">{e.onDate}</span>
              <span>{e.kind === 'INTEREST_ACCRUED' ? t('pledge.event_INTEREST_ACCRUED', { date: e.onDate, total: formatINR(e.cumulativePaise ?? 0n) }) : t(`pledge.event_${e.kind}`)}</span>
              {e.amountPaise !== null && e.kind !== 'INTEREST_ACCRUED' && <span className="tabular-nums">{formatINR(e.amountPaise)}</span>}
              {e.note && <span className="text-muted">{e.note}</span>}
              {e.by && <span className="text-muted">· {e.by}</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
