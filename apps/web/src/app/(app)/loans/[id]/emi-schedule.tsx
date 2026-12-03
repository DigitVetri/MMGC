// Owner: 3b track E. EMI schedule, what is due now (explained) and today's foreclosure quote of a non-gold loan.
// Contract slot (mounted by the loan page — the page file is the controller's): keep the export and props.
import { getTranslations } from 'next-intl/server';
import { formatINR, todayIST } from '@mmgc/domain';
import { DomainError, can, type Actor } from '@mmgc/platform';
import { emiLoanDues, emiSchedule, quoteForeclosure, type LoanDues, type LoanPageData } from '@mmgc/lending';
import type { EmiForeclosureQuote } from '@mmgc/domain';
import { Alert, Badge, Money, type BadgeTone } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { dayText } from '../new/emi/emi-format';
import { receivingBanks } from '@/server/receiving-banks';
import { EmiForecloseForm } from './emi-foreclose-form';
import { ForeclosurePrint } from './emi-foreclosure-print';
import { EmiRepaymentNote } from '../new/emi/repayment-note';

type Status = 'PAID' | 'OVERDUE' | 'DUE' | 'UPCOMING' | 'CLOSED';
const TONE: Record<Status, BadgeTone> = { PAID: 'ok', OVERDUE: 'danger', DUE: 'warn', UPCOMING: 'neutral', CLOSED: 'neutral' };

/** A read that refuses in plain words (rule still TBC, imported loan …) shows the refusal, never a crash or ₹0. */
async function plain<T>(f: () => Promise<T>): Promise<{ value: T | null; problem: string | null }> {
  try {
    return { value: await f(), problem: null };
  } catch (e) {
    if (e instanceof DomainError) return { value: null, problem: e.message };
    throw e;
  }
}

export async function EmiScheduleSection({ actor, page }: { actor: Actor; page: LoanPageData }) {
  if (page.loan.type === 'GOLD') return null;
  const t = await getTranslations('emi');
  const tb = await getTranslations('emi.buckets');
  const db = getDb();
  const today = todayIST();
  const loanId = page.loan.id;
  const view = await plain(() => emiSchedule(db, actor, loanId));
  if (!view.value) {
    return (
      <section aria-labelledby="emi-schedule-h" className="rounded-xl border border-line bg-surface p-4">
        <h2 id="emi-schedule-h" className="font-semibold">{t('schedule.title')}</h2>
        <p className="text-sm text-muted">{view.problem ?? t('schedule.none')}</p>
      </section>
    );
  }
  const closed = page.loan.status === 'CLOSED';
  const [dues, quote] = await Promise.all([
    plain<LoanDues>(() => emiLoanDues(db, loanId, today)),
    closed ? Promise.resolve({ value: null, problem: null }) : plain<EmiForeclosureQuote>(() => quoteForeclosure(db, actor, { loanId })),
  ]);
  // M2 I-9: a closed loan owes nothing more — an instalment it did not pay was closed early (never overdue).
  const rows = view.value.instalments.map((i) => ({
    ...i, status: (i.paid ? 'PAID' : closed ? 'CLOSED' : i.dueDate < today ? 'OVERDUE' : i.dueDate === today ? 'DUE' : 'UPCOMING') as Status,
  }));
  const overdue = rows.filter((r) => r.status === 'OVERDUE').length;
  return (
    <section aria-labelledby="emi-schedule-h" className="space-y-4 rounded-xl border border-line bg-surface p-4" data-testid="emi-schedule">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="emi-schedule-h" className="font-semibold">{t('schedule.title')}</h2>
        <p className="text-xs text-muted">{t('schedule.version', { version: view.value.scheduleVersion })}</p>
      </div>

      {dues.problem && <Alert tone="warn">{dues.problem}</Alert>}
      {dues.value && (
        <div className="space-y-2">
          <dl className="grid gap-3 text-sm sm:grid-cols-4">
            <div><dt className="text-muted">{t('dues.dueNow')}</dt><dd className="text-lg font-semibold"><Money paise={dues.value.totalDuePaise} /></dd></div>
            {dues.value.due.map((d) => (
              <div key={d.bucket}><dt className="text-muted">{tb(d.bucket)}</dt><dd><Money paise={d.paise} /></dd></div>
            ))}
          </dl>
          {overdue > 0 && <Alert tone="danger">{t('dues.overdue', { count: overdue })}</Alert>}
          <details className="text-sm">
            <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('dues.explain')}</summary>
            <ul className="list-disc space-y-1 pl-5 text-muted">{dues.value.explain.map((l) => <li key={l}>{l}</li>)}</ul>
          </details>
        </div>
      )}

      {!closed && <EmiRepaymentNote />}

      <table className="hidden w-full text-sm sm:table">
        <caption className="sr-only">{t('schedule.caption')}</caption>
        <thead>
          <tr className="border-b border-line text-left text-muted">
            <th scope="col" className="py-2 pr-2">{t('schedule.no')}</th>
            <th scope="col" className="py-2 pr-2">{t('schedule.dueDate')}</th>
            <th scope="col" className="py-2 pr-2 text-right">{t('schedule.emi')}</th>
            <th scope="col" className="py-2 pr-2 text-right">{t('schedule.interest')}</th>
            <th scope="col" className="py-2 pr-2 text-right">{t('schedule.principal')}</th>
            <th scope="col" className="py-2">{t('schedule.status')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.no} className="border-b border-line/60">
              <td className="py-2 pr-2 tabular-nums">{r.no}</td>
              <td className="py-2 pr-2 tabular-nums">{dayText(r.dueDate)}</td>
              <td className="py-2 pr-2 text-right"><Money paise={r.emiPaise} display="always" /></td>
              <td className="py-2 pr-2 text-right"><Money paise={r.interestPaise} display="always" /></td>
              <td className="py-2 pr-2 text-right"><Money paise={r.principalPaise} display="always" /></td>
              <td className="py-2"><Badge tone={TONE[r.status]}>{t(`schedule.statuses.${r.status}`)}</Badge></td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="space-y-2 sm:hidden" aria-label={t('schedule.caption')}>
        {rows.map((r) => (
          <li key={r.no} className="rounded-lg border border-line p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{t('schedule.cardTitle', { no: r.no, date: dayText(r.dueDate) })}</span>
              <Badge tone={TONE[r.status]}>{t(`schedule.statuses.${r.status}`)}</Badge>
            </div>
            <p className="mt-1 tabular-nums">
              {t('schedule.emi')}: <Money paise={r.emiPaise} display="always" /> · {t('schedule.interest')}: <Money paise={r.interestPaise} display="always" /> · {t('schedule.principal')}: <Money paise={r.principalPaise} display="always" />
            </p>
          </li>
        ))}
      </ul>

      {!closed && (
        <div className="space-y-2 border-t border-line pt-4" data-testid="emi-foreclosure">
          <h3 className="font-semibold">{t('foreclosure.title', { date: dayText(today) })}</h3>
          {quote.problem && <Alert tone="warn">{quote.problem}</Alert>}
          {quote.value && (
            <>
              {!quote.value.allowed && quote.value.refusal && <Alert tone="warn">{quote.value.refusal}</Alert>}
              <dl className="grid gap-3 text-sm sm:grid-cols-5">
                <div><dt className="text-muted">{t('foreclosure.total')}</dt><dd className="text-lg font-semibold"><Money paise={quote.value.totalPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('foreclosure.principal')}</dt><dd><Money paise={quote.value.principalPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('foreclosure.interest')}</dt><dd><Money paise={quote.value.interestPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('foreclosure.fees')}</dt><dd><Money paise={quote.value.feesPaise} display="always" /></dd></div>
                <div><dt className="text-muted">{t('foreclosure.charge')}</dt><dd><Money paise={quote.value.chargePaise} display="always" /></dd></div>
              </dl>
              <details className="text-sm">
                <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('foreclosure.explain')}</summary>
                <ul className="list-disc space-y-1 pl-5 text-muted">{quote.value.explain.map((l) => <li key={l}>{l}</li>)}</ul>
              </details>
              <p className="text-xs text-muted">{t('foreclosure.validToday')}</p>
              {can(actor, 'loans.view') && <ForeclosurePrint loanId={loanId} />}
              {quote.value.allowed && can(actor, 'payments.post', { branchId: page.loan.branchId }) && (
                <EmiForecloseForm
                  loanId={loanId} subHead={page.loan.subHead} totalPaise={quote.value.totalPaise.toString()} totalText={formatINR(quote.value.totalPaise, { paise: 'always' })}
                  banks={await receivingBanks(db, actor.branchId ?? '')}
                />
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
