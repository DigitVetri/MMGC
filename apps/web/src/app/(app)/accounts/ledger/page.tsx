// Owner: 3a track D. Ledger: trial balance, chart of accounts with derived balances, postings with drill-down,
// reversal requests (asked with a reason; an MD approves), imported-loan opening balances, bank accounts.
import { Suspense } from 'react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { isUuid } from '@mmgc/domain';
import {
  canDecideReversal, getTransaction, listAccountBalances, listReversalRequests, listTransactions, openingBalancesStatus, trialBalance,
  type LedgerTransactionDetail,
} from '@mmgc/ledger';
import { NotFoundError, can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, Money, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { accountLabel, narrationLabel } from './labels';
import { AddBankAccountForm, DecideReversalForms, OpeningBalancesForm, PostingsList, RequestReversalForm } from './ledger-forms';

type SP = Promise<{ open?: string; account?: string; page?: string; sort?: string }>;
const PAGE_SIZE = 25;

export default async function LedgerPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'ledger.view' });
  const sp = await searchParams;
  const t = await getTranslations('ledger');
  const tLoanType = await getTranslations('loanTypes');
  const lt = (k: string) => (tLoanType.has(k as never) ? tLoanType(k as never) : k);
  const name = (a: { code: string; name: string }) => accountLabel(t as never, lt, a);
  const format = await getFormatter();
  const db = getDb();
  const accountId = sp.account && isUuid(sp.account) ? sp.account : undefined;
  const page = Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1);
  const [tb, accounts, txns, requests, opening] = await Promise.all([
    trialBalance(db, user.actor),
    listAccountBalances(db, user.actor),
    listTransactions(db, user.actor, { page, pageSize: PAGE_SIZE, accountId }),
    listReversalRequests(db, user.actor),
    openingBalancesStatus(db, user.actor),
  ]);
  let detail: LedgerTransactionDetail | null = null;
  let missing = false;
  if (sp.open) {
    if (!isUuid(sp.open)) missing = true;
    else try {
      detail = await getTransaction(db, user.actor, sp.open);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
      missing = true;
    }
  }
  const account = accountId ? accounts.find((a) => a.id === accountId) : undefined;
  const pages = Math.max(1, Math.ceil(txns.total / PAGE_SIZE));
  const isMd = canDecideReversal(user.actor);
  // I-3: the "Post opening balances" run is the worker's; its progress is saved after every loan (reload to refresh).
  const run = opening.run;
  const runOpen = run?.status === 'QUEUED' || run?.status === 'RUNNING';
  const runWho = run?.requestedByName ?? t('openingUnknownStarter');
  const when = (d: Date) => format.dateTime(d, { dateStyle: 'medium', timeStyle: 'short' });
  const runLine = !run ? null : runOpen ? (
    <Alert tone="info">
      {t('openingRunActive', { name: runWho, at: when(run.startedAt), posted: run.posted, failed: run.failed, remaining: opening.pending })}
    </Alert>
  ) : run.status === 'STOPPED' ? (
    <Alert tone="warn">{t('openingRunStopped', { name: runWho, posted: run.posted })}</Alert>
  ) : (
    <p className="text-sm text-muted">
      {t('openingRunDone', { name: runWho, at: when(run.finishedAt ?? run.startedAt), posted: run.posted, skipped: run.skipped, failed: run.failed })}
    </p>
  );
  const qs = (over: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { account: accountId, page: String(page), ...over };
    for (const [k, v] of Object.entries(merged)) if (v && !(k === 'page' && v === '1')) p.set(k, v);
    const s = p.toString();
    return s ? `/accounts/ledger?${s}` : '/accounts/ledger';
  };

  const panel = detail ? (
    <div className="space-y-5 p-4">
      <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-xs uppercase tracking-wide text-muted">{t('detailDate')}</dt><dd className="tabular-nums">{detail.businessDate}</dd></div>
        <div><dt className="text-xs uppercase tracking-wide text-muted">{t('detailKind')}</dt><dd>{t(`kind.${detail.kind}`)}</dd></div>
        <div><dt className="text-xs uppercase tracking-wide text-muted">{t('detailPostedBy')}</dt><dd>{detail.postedByName ?? t('detailSystem')}</dd></div>
        <div><dt className="text-xs uppercase tracking-wide text-muted">{t('detailPostedAt')}</dt><dd className="tabular-nums">{format.dateTime(detail.postedAt, { dateStyle: 'medium', timeStyle: 'short' })}</dd></div>
        {detail.sourceType && (
          <div><dt className="text-xs uppercase tracking-wide text-muted">{t('detailSource')}</dt>
            <dd>{['payout', 'loan_event', 'ledger_transaction'].includes(detail.sourceType) ? t(`source.${detail.sourceType as 'payout'}`) : detail.sourceType}</dd></div>
        )}
        {detail.loanId && (
          <div><dt className="text-xs uppercase tracking-wide text-muted">{t('detailLoan')}</dt><dd><Link className="text-accent underline" href={`/loans/${detail.loanId}`}>{t('openLoan')}</Link></dd></div>
        )}
      </dl>
      <p className="text-ink">{narrationLabel(t as never, detail)}</p>
      <div tabIndex={0} role="region" aria-label={t('linesCaption')} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-accent">
        <table className="w-full text-sm" data-cards>
          <caption className="sr-only">{t('linesCaption')}</caption>
          <thead className="bg-sunken text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-2">{t('colName')}</th><th className="px-3 py-2">{t('colSide')}</th>
              <th className="px-3 py-2 text-right">{t('colDebit')}</th><th className="px-3 py-2 text-right">{t('colCredit')}</th>
            </tr>
          </thead>
          <tbody>
            {detail.lines.map((l) => (
              <tr key={l.lineNo} className="border-t border-line">
                <td data-label={t('colName')} className="px-3 py-2">{name({ code: l.accountCode, name: l.accountName })} <span className="block text-xs text-muted">{l.accountCode}</span></td>
                <td data-label={t('colSide')} className="px-3 py-2">{t(`side.${l.side}`)}</td>
                <td data-label={t('colDebit')} className="px-3 py-2 text-right">{l.side === 'DR' ? <Money paise={l.amountPaise} /> : '—'}</td>
                <td data-label={t('colCredit')} className="px-3 py-2 text-right">{l.side === 'CR' ? <Money paise={l.amountPaise} /> : '—'}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-line font-semibold">
              <td className="px-3 py-2" colSpan={2}>{t('totals')}</td>
              <td data-label={t('colDebit')} className="px-3 py-2 text-right"><Money paise={detail.lines.filter((l) => l.side === 'DR').reduce((s, l) => s + l.amountPaise, 0n)} /></td>
              <td data-label={t('colCredit')} className="px-3 py-2 text-right"><Money paise={detail.lines.filter((l) => l.side === 'CR').reduce((s, l) => s + l.amountPaise, 0n)} /></td>
            </tr>
          </tbody>
        </table>
      </div>
      {detail.reversesId && (
        <Alert tone="info">
          {t('reversesLine', { txnNo: detail.reversesTxnNo ?? '' })} {detail.reason && t('reversalReason', { reason: detail.reason })}{' '}
          <Link className="underline" href={qs({ open: detail.reversesId })}>{t('openReversed', { txnNo: detail.reversesTxnNo ?? '' })}</Link>
        </Alert>
      )}
      {detail.reversedBy && (
        <Alert tone="info">
          {t('reversedByLine', { txnNo: detail.reversedBy.txnNo })}{' '}
          <Link className="underline" href={qs({ open: detail.reversedBy.id })}>{t('openReversed', { txnNo: detail.reversedBy.txnNo })}</Link>
        </Alert>
      )}
      {!detail.reversedBy && (
        <section className="space-y-2 border-t border-line pt-4">
          <h3 className="font-medium text-ink">{t('reversalTitle')}</h3>
          {detail.kind === 'REVERSAL' ? (
            <p className="text-sm text-muted">{t('reversalNotForReversal')}</p>
          ) : detail.sourceType === 'payout' ? (
            <p className="text-sm text-muted">{t('reversalNotForPayout')}</p>
          ) : detail.reversalRequest ? (
            <>
              <Alert tone="warn">{t('reversalPending', { name: detail.reversalRequest.requestedByName ?? '—', reason: detail.reversalRequest.reason })}</Alert>
              {isMd && (detail.reversalRequest.requestedById === user.staff.id
                ? <p className="text-sm text-muted">{t('reversalYours')}</p>
                : <DecideReversalForms transactionId={detail.id} />)}
            </>
          ) : (
            <>
              <p className="text-sm text-muted">{t('reversalHelp')}</p>
              {/* D-2: only Accounts ask for a reversal (ledger.reverse.request). */}
              {can(user.actor, 'ledger.reverse.request') && <RequestReversalForm transactionId={detail.id} />}
            </>
          )}
        </section>
      )}
    </div>
  ) : missing ? (
    <div className="p-4"><Alert tone="danger">{t('notFound')}</Alert></div>
  ) : null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />

      <Card>
        <CardHeader title={t('trialBalance')} actions={tb.debitPaise === tb.creditPaise
          ? <Badge tone="ok">{t('balanced')}</Badge> : <Badge tone="danger">{t('notBalanced')}</Badge>} />
        <dl className="grid gap-px bg-line sm:grid-cols-2">
          <div className="bg-surface px-4 py-3"><dt className="text-xs uppercase tracking-wide text-muted">{t('totalDebits')}</dt><dd className="text-xl font-semibold"><Money paise={tb.debitPaise} /></dd></div>
          <div className="bg-surface px-4 py-3"><dt className="text-xs uppercase tracking-wide text-muted">{t('totalCredits')}</dt><dd className="text-xl font-semibold"><Money paise={tb.creditPaise} /></dd></div>
        </dl>
      </Card>

      {isMd && (
        <Card>
          <CardHeader title={t('requestsTitle')} />
          {requests.length === 0 ? (
            <CardBody><EmptyState title={t('requestsEmpty')} /></CardBody>
          ) : (
            <ul className="divide-y divide-line">
              {requests.map((r) => (
                <li key={r.actionItemId} className="px-4 py-3">
                  <Link className="flex min-h-11 items-center text-accent underline" href={qs({ open: r.transactionId })} scroll={false}>
                    {t('requestLine', { txnNo: r.txnNo, reason: r.reason, name: r.requestedByName ?? '—' })}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <Card>
        <CardHeader title={account ? t('transactionsFor', { account: name(account) }) : t('transactionsTitle')}
          actions={account ? <Link className="text-sm text-accent underline" href="/accounts/ledger">{t('showAll')}</Link> : undefined} />
        <Suspense>
          <PostingsList
            rows={txns.rows.map((r) => ({
              id: r.id, txnNo: r.txnNo, businessDate: r.businessDate, kind: r.kind, narration: narrationLabel(t as never, r), amountPaise: r.amountPaise.toString(), reversed: r.reversed,
            }))}
            caption={t('transactionsCaption')}
            panelTitle={detail ? t('postingTitle', { txnNo: detail.txnNo }) : missing ? t('notFoundTitle') : ''}
          >
            {panel}
          </PostingsList>
        </Suspense>
        {pages > 1 && (
          <nav className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-sm" aria-label={t('pageOf', { page, pages })}>
            {page > 1 ? <Link className="flex min-h-11 items-center text-accent underline" href={qs({ page: String(page - 1) })}>{t('prevPage')}</Link> : <span />}
            <span className="tabular-nums text-muted">{t('pageOf', { page, pages })}</span>
            {page < pages ? <Link className="flex min-h-11 items-center text-accent underline" href={qs({ page: String(page + 1) })}>{t('nextPage')}</Link> : <span />}
          </nav>
        )}
      </Card>

      <Card>
        <CardHeader title={t('accountsTitle')} />
        {accounts.length === 0 ? (
          <CardBody><EmptyState title={t('accountsEmpty')} /></CardBody>
        ) : (
          <div tabIndex={0} role="region" aria-label={t('accountsCaption')} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-accent">
            <table className="w-full text-sm" data-cards>
              <caption className="sr-only">{t('accountsCaption')}</caption>
              <thead className="bg-sunken text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">{t('colName')}</th><th className="px-3 py-2">{t('colType')}</th>
                  <th className="px-3 py-2 text-right">{t('colDebit')}</th><th className="px-3 py-2 text-right">{t('colCredit')}</th>
                  <th className="px-3 py-2 text-right">{t('colBalance')}</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className="border-t border-line">
                    <td data-label={t('colName')} className="px-3 py-2">
                      <Link className="text-accent underline" href={`/accounts/ledger?account=${a.id}`} aria-label={t('showFor', { account: name(a) })}>{name(a)}</Link>
                      <span className="block text-xs text-muted">{a.code}</span>
                      {!a.active && <Badge tone="neutral">{t('closed')}</Badge>}
                    </td>
                    <td data-label={t('colType')} className="px-3 py-2">{t(`type.${a.type}`)}</td>
                    <td data-label={t('colDebit')} className="px-3 py-2 text-right"><Money paise={a.debitPaise} /></td>
                    <td data-label={t('colCredit')} className="px-3 py-2 text-right"><Money paise={a.creditPaise} /></td>
                    <td data-label={t('colBalance')} className="px-3 py-2 text-right font-medium"><Money paise={a.balancePaise} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title={t('openingTitle')} />
        <CardBody className="space-y-3">
          <p className="text-sm text-ink">{t('openingPending', { count: opening.pending })}</p>
          {/* I-2: a reversed opening balance is not "pending": it needs a corrected figure, never the same one again. */}
          {opening.reversed > 0 && <Alert tone="warn">{t('openingReversed', { count: opening.reversed })}</Alert>}
          {runLine}
          <p className="text-sm text-muted">{t('openingHelp')}</p>
          {can(user.actor, 'ledger.openingBalances.post') && opening.pending > 0 && !runOpen && <OpeningBalancesForm />}
        </CardBody>
      </Card>

      {can(user.actor, 'ledger.accounts.manage') && (
        <Card>
          <CardHeader title={t('bankTitle')} />
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{t('bankHelp')}</p>
            <AddBankAccountForm />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
