// Owner: Stage 5 track B (slot on /takeovers/[id]; signature fixed by the contract). Lender payouts per approved lender
// loan: prepare (Accounts pick MMGC's paying account — unavailable accounts are never offered), the transfer proof (the
// preparer), check (a different person), cancel (the switch), lender confirmed (DV 5.084), transfer failed (DV 5.087);
// and the case's money at risk.
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { payoutSourceAccounts } from '@mmgc/ledger';
import { can, getRequiredSetting, type Actor } from '@mmgc/platform';
import { getTakeover, lineApprovedPaise, takeoverAckState, listLenderPayouts, liveVerifiedLenderAccounts, maskLenderAccount, moneyAtRiskOfTakeover } from '@mmgc/takeovers';
import { Badge, Card, CardBody, CardHeader, buttonClass } from '@mmgc/ui';
import { getDocumentContact, whatsAppLink } from '@mmgc/kyc';
import { documentFileUrl } from '@/server/documents';
import { getDb } from '@/server/db';
import { ApproveBackdate, CancelPayout, CheckPayout, LenderConfirmed, OverpayApproval, PayoutProof, PreparePayout, TransferFailed } from '../_b/views';

export async function PayoutsSection({ actor, takeoverId }: { actor: Actor; takeoverId: string }) {
  const db = getDb();
  const tk = await getTakeover(db, actor, takeoverId);
  if (!['APPROVED', 'PAYING', 'PAID', 'COLLECTED', 'REAPPRAISED', 'CONVERTING', 'BACKED_OUT', 'IN_RECOVERY', 'CLOSED'].includes(tk.status)) return null;
  const t = await getTranslations('takeoverPayouts');
  const mayPrepare = can(actor, 'takeover.pay.prepare', { branchId: tk.branchId });
  const mayCheck = can(actor, 'takeover.pay.check', { branchId: tk.branchId });
  const [payouts, risk] = await Promise.all([listLenderPayouts(db, actor, takeoverId), moneyAtRiskOfTakeover(db, takeoverId)]);
  const modes = mayPrepare ? await getRequiredSetting(db, 'takeover.paymentModes').then((m) => m.modes as string[]).catch(() => [] as string[]) : [];
  const sources = mayPrepare ? await payoutSourceAccounts(db, tk.branchId) : [];
  // The branch cash account is created by the first cash payout of the branch (never on a page load).
  const cash = modes.includes('CASH') ? sources.find((s) => s.kind === 'CASH') ?? null : null;
  const rupees = (p: bigint) => (Number(p) / 100).toString();
  // DV 5.090: the customer's acknowledgement of payment, and its wa.me message in the customer's language.
  const ack = await takeoverAckState(db, takeoverId);
  let waHref: string | null = null;
  if (ack?.documentId) {
    try {
      const contact = await getDocumentContact(db, actor, ack.customerCid);
      if (contact.whatsappPhone) waHref = whatsAppLink(contact.whatsappPhone, t(contact.preferredLanguage === 'ta' ? 'ack.waTa' : 'ack.waEn', { name: contact.fullName, ref: tk.ref, amount: formatINR(ack.totalPaise) }));
    } catch { waHref = null; }
  }
  return (
    <Card>
      <CardHeader title={t('sectionTitle')} />
      <CardBody className="space-y-4">
        {risk && (
          <p className="text-sm">
            {t('atRisk', { amount: formatINR(risk.amountPaise) })} <Badge tone={risk.escalationLevel >= 3 ? 'danger' : risk.escalationLevel > 0 ? 'warn' : 'navy'}>{t(`level.${risk.escalationLevel}`)}</Badge>
          </p>
        )}
        {ack && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-semibold">{t('ack.title')}</span>
            {ack.documentId
              ? <a href={documentFileUrl(ack.documentId, actor.staffId, { download: true })} className={buttonClass('secondary')}>{t('ack.download')}</a>
              : <Badge tone="warn">{t('ack.waiting')}</Badge>}
            {waHref && <a href={waHref} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary')}>{t('ack.whatsapp')}</a>}
          </div>
        )}
        {await Promise.all(tk.lines.filter((l) => l.approved).map(async (l) => {
          const mine = payouts.filter((p) => p.lenderLoanId === l.id);
          const prepared = mine.find((p) => p.status === 'PREPARED');
          const paid = mine.find((p) => p.id === l.payoutId);
          // Review T-05: a takeover running at go-live (no request) has lenders paid before go-live, with no payout.
          const paidBeforeGoLive = tk.requestId === null && !l.payoutId && l.paidPaise !== null;
          const accounts = mayPrepare && !l.payoutId && l.paidPaise === null && !prepared ? await liveVerifiedLenderAccounts(db, l.lenderId) : [];
          return (
            <section key={l.id} className="space-y-2 rounded-lg border border-line p-3" aria-label={`${l.lineNo}. ${l.lenderName}`}>
              <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                {l.lineNo}. {l.lenderName} <span className="tabular-nums text-sm font-normal text-muted">{t('approvedAmount', { amount: formatINR(lineApprovedPaise(l)) })}</span>
                {paid && <Badge tone="ok">{t('paid', { amount: formatINR(paid.amountPaise) })}</Badge>}
                {paidBeforeGoLive && <Badge tone="ok">{t('paidBeforeGoLive', { amount: formatINR(l.paidPaise!) })}</Badge>}
                {l.lenderConfirmed && <Badge tone="ok">{t('confirmedBadge')}</Badge>}
              </h3>
              {mine.filter((p) => p.status === 'CANCELLED').map((p) => <p key={p.id} className="text-xs text-muted">{t('cancelledLine', { amount: formatINR(p.amountPaise), reason: p.cancelReason ?? '' })}</p>)}
              {!l.payoutId && !paidBeforeGoLive && !prepared && can(actor, 'takeover.convert', { branchId: tk.branchId }) && <OverpayApproval takeoverId={tk.id} lenderLoanId={l.id} />}
              {!l.payoutId && !paidBeforeGoLive && !prepared && mayPrepare && (
                <PreparePayout takeoverId={tk.id} lenderLoanId={l.id} amountRupees={rupees(lineApprovedPaise(l))} modes={modes}
                  bankSources={sources.filter((s) => s.kind === 'BANK').map((s) => ({ value: s.id, label: `${s.name}${s.last4 ? ` ···${s.last4}` : ''}` }))}
                  cashSource={cash ? { value: cash.id, label: t('branchCash') } : null}
                  lenderAccounts={accounts.map((a) => ({ value: a.id, kind: a.kind, label: `${a.holderName} ${maskLenderAccount(a)}` }))} />
              )}
              {prepared && (
                <div className="space-y-2 text-sm">
                  <p>{t('preparedLine', { amount: formatINR(prepared.amountPaise), mode: prepared.mode, source: `${prepared.sourceName}${prepared.sourceLast4 ? ` ···${prepared.sourceLast4}` : ''}` })}
                    {prepared.reference ? ` · UTR ${prepared.reference}` : ''}</p>
                  {prepared.businessDate && (
                    <p>
                      <Badge tone={prepared.backdateApprovedBy ? 'ok' : 'warn'}>{t(prepared.backdateApprovedBy ? 'backdate.approved' : 'backdate.waiting', { date: prepared.businessDate })}</Badge>
                      {!prepared.backdateApprovedBy && prepared.preparedBy !== actor.staffId && can(actor, 'requests.approve.oh', { branchId: tk.branchId }) && <ApproveBackdate takeoverId={tk.id} payoutId={prepared.id} version={prepared.version} />}
                    </p>
                  )}
                  {prepared.mode !== 'CASH' && <Badge tone={prepared.proofDocumentId ? 'ok' : 'warn'}>{prepared.proofDocumentId ? t('proofAttached') : t('proofMissing')}</Badge>}
                  {prepared.preparedBy === actor.staffId && prepared.mode !== 'CASH' && <PayoutProof payoutId={prepared.id} version={prepared.version} />}
                  {mayCheck && prepared.preparedBy !== actor.staffId && <CheckPayout takeoverId={tk.id} payoutId={prepared.id} version={prepared.version} />}
                  {prepared.preparedBy === actor.staffId && <p className="text-xs text-muted">{t('otherChecks')}</p>}
                  {(mayPrepare || mayCheck) && <CancelPayout takeoverId={tk.id} payoutId={prepared.id} version={prepared.version} />}
                </div>
              )}
              {paidBeforeGoLive && !l.lenderConfirmed && mayPrepare && <LenderConfirmed takeoverId={tk.id} lenderLoanId={l.id} />}
              {paid && !l.lenderConfirmed && (
                <div className="flex flex-wrap gap-4">
                  {mayPrepare && <LenderConfirmed takeoverId={tk.id} lenderLoanId={l.id} />}
                  {mayCheck && <TransferFailed takeoverId={tk.id} payoutId={paid.id} />}
                </div>
              )}
            </section>
          );
        }))}
      </CardBody>
    </Card>
  );
}
