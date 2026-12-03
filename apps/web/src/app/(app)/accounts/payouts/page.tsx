// Owner: 3a track D. Payout queues: Accounts prepares, a different person checks (checking books the loan).
import { Suspense } from 'react';
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { BRANCH_CASH, listPayouts, listPayoutsToCheck, listPayoutsToPrepare } from '@mmgc/lending';
import { SettingUnreadableError, can, getSettingStrict } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { AttachProofForm, CancelPayoutForm, CheckForm, PayoutQueue, PrepareForm, type QueueRow } from './payout-forms';

type SP = Promise<{ open?: string; sort?: string; prepared?: string; booked?: string; lot?: string; cancelled?: string }>;

export default async function PayoutsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'payout.check' });
  const sp = await searchParams;
  const t = await getTranslations('payout');
  const format = await getFormatter();
  const db = getDb();
  const [toPrepare, toCheck, recent, limits] = await Promise.all([
    listPayoutsToPrepare(db, user.actor),
    listPayoutsToCheck(db, user.actor),
    listPayouts(db, user.actor, {}),
    // Same fail-closed read as the service: an unreadable stored limit blocks cash.
    getSettingStrict(db, 'cash.limits').catch((e: unknown) => {
      if (e instanceof SettingUnreadableError) return null;
      throw e;
    }),
  ]);
  const cashLimit = limits ? BigInt(limits.loanCashBlockAtPaise) : null;
  const canPrepare = can(user.actor, 'payout.prepare');
  const canCheck = can(user.actor, 'payout.check') && can(user.actor, 'loans.book');
  const me = user.staff.id;

  const rows: QueueRow[] = [
    ...toPrepare.map((r) => ({
      id: r.requestId, kind: 'prepare' as const, ref: r.ref, customerCid: r.customerCid, customerName: r.customerName,
      amountPaise: r.amountPaise.toString(), preparedByName: null, since: r.stepStartedAt?.toISOString() ?? null,
      sinceText: r.stepStartedAt ? format.relativeTime(r.stepStartedAt) : null,
    })),
    ...toCheck.map((p) => ({
      id: p.id, kind: 'check' as const, ref: p.requestRef, customerCid: p.customerCid ?? '', customerName: p.customerName ?? '',
      amountPaise: p.amountPaise.toString(), preparedByName: p.preparedByName, since: p.preparedAt.toISOString(),
      sinceText: format.relativeTime(p.preparedAt),
    })),
  ];
  const prep = sp.open ? toPrepare.find((r) => r.requestId === sp.open) : undefined;
  const chk = sp.open && !prep ? toCheck.find((p) => p.id === sp.open) : undefined;
  const panelTitle = prep ? t('prepareTitle') : chk ? t('checkTitle') : sp.open ? t('notFoundTitle') : '';
  const recentDone = recent.filter((p) => p.status !== 'PREPARED').slice(0, 50);
  const tone = { PREPARED: 'warn', PAID: 'ok', CANCELLED: 'neutral' } as const;

  const summary = (ref: string, cid: string, name: string, amount: bigint) => (
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div><dt className="text-xs uppercase tracking-wide text-muted">{t('summaryRef')}</dt><dd className="tabular-nums">{ref}</dd></div>
      <div><dt className="text-xs uppercase tracking-wide text-muted">{t('summaryCustomer')}</dt><dd>{name} <span className="text-xs tabular-nums text-muted">{cid}</span></dd></div>
      <div><dt className="text-xs uppercase tracking-wide text-muted">{t('summaryAmount')}</dt><dd className="text-xl font-semibold"><Money paise={amount} /></dd></div>
    </dl>
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Alert tone="info">{t('twoPersonRule')}</Alert>
      {sp.booked && <Alert tone="ok">{t('booked', { subHead: sp.booked, lotNo: sp.lot ?? '' })}</Alert>}
      {sp.prepared && <Alert tone="ok">{t('prepared', { ref: sp.prepared === '1' ? '' : sp.prepared })}</Alert>}
      {sp.cancelled && <Alert tone="ok">{t('cancelled')}</Alert>}

      <Card>
        <CardHeader title={t('waitingTitle')} />
        <Suspense>
          <PayoutQueue rows={rows} panelTitle={panelTitle}>
            {prep ? (
              <div className="space-y-5 p-4">
                {summary(prep.ref, prep.customerCid, prep.customerName, prep.amountPaise)}
                {/* M2 C-6: the payout is the net — what is taken off the request's amount is shown, never paid out. */}
                {prep.deduction && (
                  <p className="text-sm text-muted tabular-nums" data-testid="payout-net-line">
                    {prep.deduction.penalPaise > 0n
                      ? t('netLineWithPenal', { gross: formatINR(prep.deduction.grossPaise), interest: formatINR(prep.deduction.interestPaise), penal: formatINR(prep.deduction.penalPaise), net: formatINR(prep.amountPaise) })
                      : t('netLine', { gross: formatINR(prep.deduction.grossPaise), interest: formatINR(prep.deduction.interestPaise), net: formatINR(prep.amountPaise) })}
                  </p>
                )}
                {prep.amountProblem && <Alert tone="warn">{prep.amountProblem}</Alert>}
                <p className="text-sm text-muted">{t('summaryRaisedBy')}: {prep.raisedByName}</p>
                {!canPrepare ? (
                  <Alert tone="info">{t('prepareOnlyAccounts')}</Alert>
                ) : prep.raisedBy === me ? (
                  <Alert tone="warn">{t('youRaised')}</Alert>
                ) : (
                  <PrepareForm
                    key={prep.requestId}
                    requestId={prep.requestId}
                    requestRef={prep.ref}
                    version={prep.version}
                    cashAllowed={cashLimit !== null && prep.amountProblem === null && prep.amountPaise < cashLimit}
                    cashBlockedText={cashLimit === null ? t('cashLimitUnreadable') : t('cashBlocked', { amount: formatINR(prep.amountPaise), limit: formatINR(cashLimit) })}
                    cashLimitHint={cashLimit === null ? t('cashLimitUnreadable') : t('cashLimitHint', { limit: formatINR(cashLimit) })}
                    cashAccounts={(() => {
                      const cash = prep.sourceAccounts.filter((a) => a.kind === 'CASH').map((a) => ({ id: a.id, name: a.name }));
                      // No cash account yet for this branch: it is created when this payout is prepared.
                      return cash.length ? cash : [{ id: BRANCH_CASH, name: t('branchCash') }];
                    })()}
                    bankSources={prep.sourceAccounts.filter((a) => a.kind === 'BANK').map((a) => ({
                      id: a.id, label: a.last4 ? `${a.name} — ${a.bankName ?? ''} ••${a.last4}` : a.name,
                    }))}
                    customerBanks={prep.bankAccounts.map((b) => ({
                      id: b.id, label: t('beneficiaryOption', { bank: b.bankName ?? t('beneficiaryUnknownBank'), last4: b.last4 }),
                    }))}
                    customerUpiIds={prep.upiIds.map((u) => ({ id: u.id, label: u.masked }))}
                  />
                )}
              </div>
            ) : chk ? (
              <div className="space-y-5 p-4">
                {summary(chk.requestRef, chk.customerCid ?? '', chk.customerName ?? '', chk.amountPaise)}
                <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                  <div><dt className="text-xs uppercase tracking-wide text-muted">{t('colMode')}</dt><dd>{t(`mode.${chk.mode}`)}</dd></div>
                  <div><dt className="text-xs uppercase tracking-wide text-muted">{t('fromAccount')}</dt><dd>{chk.sourceAccount.name} <span className="text-xs text-muted">{chk.sourceAccount.code}</span></dd></div>
                  <div>
                    <dt className="text-xs uppercase tracking-wide text-muted">{t('toAccount')}</dt>
                    <dd>
                      {chk.mode === 'CASH' ? t('toCash')
                        : chk.mode === 'UPI' ? chk.beneficiaryUpi
                        : chk.beneficiaryBank ? t('toBank', { bank: chk.beneficiaryBank.bankName ?? t('beneficiaryUnknownBank'), last4: chk.beneficiaryBank.last4 }) : '—'}
                    </dd>
                  </div>
                  <div><dt className="text-xs uppercase tracking-wide text-muted">{t('reference')}</dt><dd className="tabular-nums">{chk.reference ?? '—'}</dd></div>
                </dl>
                <p className="text-sm text-muted">{t('preparedByLine', { name: chk.preparedByName, when: format.relativeTime(chk.preparedAt) })}</p>
                {chk.proofDocumentId ? (
                  <p><a className="text-accent underline" href={`/accounts/payouts/proof/${chk.id}`} target="_blank" rel="noopener">{t('viewProof')}</a></p>
                ) : chk.mode !== 'CASH' ? (
                  <Alert tone="warn">{t('proofMissing')}</Alert>
                ) : null}
                <p className="text-sm text-muted">{t('checkHelp')}</p>
                <CheckForm
                  payoutId={chk.id}
                  version={chk.version}
                  amountText={formatINR(chk.amountPaise)}
                  blockedReason={!canCheck ? t('checkNoPermission') : chk.preparedBy === me ? t('youPrepared') : chk.raisedBy === me ? t('youRaised') : null}
                />
                {/* I-1: only the preparer supplies (or replaces) the payment proof; the checker only checks it. */}
                {canPrepare && chk.mode !== 'CASH' && chk.preparedBy === me && (
                  <section className="space-y-2 border-t border-line pt-4">
                    <h3 className="font-medium text-ink">{t('attachTitle')}</h3>
                    <AttachProofForm payoutId={chk.id} version={chk.version} requestId={chk.requestId} />
                  </section>
                )}
                <section className="space-y-2 border-t border-line pt-4">
                  <h3 className="font-medium text-ink">{t('cancelTitle')}</h3>
                  <CancelPayoutForm payoutId={chk.id} version={chk.version} />
                </section>
              </div>
            ) : sp.open ? (
              <div className="p-4"><Alert tone="info">{t('notFound')}</Alert></div>
            ) : null}
          </PayoutQueue>
        </Suspense>
      </Card>

      <Card>
        <CardHeader title={t('recentTitle')} />
        {recentDone.length === 0 ? (
          <CardBody><EmptyState title={t('recentEmpty')} /></CardBody>
        ) : (
          <div tabIndex={0} role="region" aria-label={t('recentTitle')} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-accent">
            <table className="w-full text-sm" data-cards>
              <caption className="sr-only">{t('recentTitle')}</caption>
              <thead className="bg-sunken text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">{t('colRequest')}</th><th className="px-3 py-2">{t('colCustomer')}</th>
                  <th className="px-3 py-2 text-right">{t('colAmount')}</th><th className="px-3 py-2">{t('colMode')}</th>
                  <th className="px-3 py-2">{t('colStatus')}</th><th className="px-3 py-2">{t('colPreparedBy')}</th>
                </tr>
              </thead>
              <tbody>
                {recentDone.map((p) => (
                  <tr key={p.id} className="border-t border-line">
                    <td data-label={t('colRequest')} className="px-3 py-2 tabular-nums">{p.requestRef}</td>
                    <td data-label={t('colCustomer')} className="px-3 py-2">{p.customerName} <span className="text-xs tabular-nums text-muted">{p.customerCid}</span></td>
                    <td data-label={t('colAmount')} className="px-3 py-2 text-right"><Money paise={p.amountPaise} /></td>
                    <td data-label={t('colMode')} className="px-3 py-2">{t(`mode.${p.mode}`)}</td>
                    <td data-label={t('colStatus')} className="px-3 py-2"><Badge tone={tone[p.status]}>{t(`status.${p.status}`)}</Badge></td>
                    <td data-label={t('colPreparedBy')} className="px-3 py-2">{p.preparedByName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
