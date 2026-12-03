// Owner: 3b track C. Part release of one loan: tick jewels → live amount → ask for approval (LOAN_PART_RELEASE,
// placeholder OH chain); a returned request is sent again from here; an approved one is completed at the counter
// (payment + new reference photos), then the jewels are handed back (hand-back screen).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { partReleaseView, quotePartRelease, servicingReleaseGate, type PartReleaseView } from '@mmgc/lending';
import type { Tx } from '@mmgc/db';
import { DomainError, can } from '@mmgc/platform';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { receivingBanks } from '@/server/receiving-banks';
import { requireUser } from '@/server/session';
import { CompleteForm } from './complete-form';
import { dayText } from './day-text';
import { JewelPicker } from './jewel-picker';
import { QuoteView } from './quote-view';
import { toQuoteWire } from './quote-wire';

async function plain<T>(f: () => Promise<T>): Promise<{ value: T | null; problem: string | null }> {
  try {
    return { value: await f(), problem: null };
  } catch (e) {
    if (e instanceof DomainError) return { value: null, problem: e.message };
    throw e;
  }
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser({ permission: 'partRelease.request' });
  const t = await getTranslations('partRelease');
  const tc = await getTranslations('closing');
  const db = getDb();
  const v = await plain<PartReleaseView>(() => partReleaseView(db, user.actor, id));
  if (!v.value) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <Alert tone="warn">{v.problem}</Alert>
        <Link href="/loans/part-release" className="inline-flex min-h-11 items-center text-sm font-medium underline">{t('find.intro')}</Link>
      </div>
    );
  }
  const view = v.value;
  const r = view.request;
  const header = <PageHeader title={t('title')} subtitle={tc('quote.loanLine', { subHead: view.loan.subHead, customer: view.loan.customerName, cid: view.loan.customerCid })} />;
  const jewels = view.jewels.map((j) => ({ id: j.id, lineNo: j.lineNo, description: j.description, category: j.category, grossMg: j.grossMg, netMg: j.netMg, purityPpt: j.purityPpt }));
  const frozen = view.lot?.frozen ? <Alert tone="warn">{tc('actions.lotFrozen', { lotNo: view.lot.lotNo })}</Alert> : null;

  if (r?.status === 'COMPLETED') {
    const q = await plain(() => quotePartRelease(db, user.actor, { loanId: view.loan.id, jewelIds: r.data.jewelIds }));
    const released = view.jewels.filter((j) => r.data.jewelIds.includes(j.id));
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        {header}
        {frozen}
        <section aria-labelledby="pr-complete-h" className="space-y-4 rounded-xl border border-line bg-surface p-4">
          <h2 id="pr-complete-h" className="font-semibold">{t('complete.heading')}</h2>
          <p className="text-sm">{t('complete.approved', { ref: r.ref })}</p>
          <ul className="list-disc pl-5 text-sm">{released.map((j) => <li key={j.id}>{t('pick.jewel', { lineNo: j.lineNo, description: j.description })}</li>)}</ul>
          <p className="text-xs text-muted">{t('complete.todayNote')}</p>
          {q.problem && <Alert tone="warn">{q.problem}</Alert>}
          {q.value && <QuoteView quote={toQuoteWire(q.value)} rateDateText={dayText(q.value.rateDate)} />}
          {q.value?.ok && !view.lot?.frozen && (
            <CompleteForm loanId={view.loan.id} requestId={r.id} requiredPaise={q.value.requiredPaymentPaise.toString()} canHandBack={can(user.roles, 'custody.handover.give')}
              banks={await receivingBanks(db, user.actor.branchId ?? '')} />
          )}
        </section>
      </div>
    );
  }
  if (r?.status === 'PENDING') {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        {header}
        <Alert tone="info">{t('request.pendingNoStep', { ref: r.ref })}</Alert>
      </div>
    );
  }
  const returned = r?.status === 'RETURNED' && r.raisedBy === user.actor.staffId ? r : null;
  // H (3b integration): released jewels still to hand back — the completion's confirmation and the hand-back link stay
  // after the action refreshes this page (the counter form unmounts once its request is done).
  const waiting = view.lot ? await servicingReleaseGate(db as unknown as Tx, { lotId: view.lot.id, purpose: 'RETURN_TO_CUSTOMER', jewelIds: null }) : null;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {header}
      {frozen}
      {waiting?.requestId && (
        <div className="space-y-2">
          <Alert tone="ok">{t('complete.done')}</Alert>
          {can(user.roles, 'custody.handover.give') && (
            <Link href={`/loans/${view.loan.id}/hand-back`} className={buttonClass('primary')}>{t('complete.handBack')}</Link>
          )}
        </div>
      )}
      {returned && <Alert tone="warn">{t('request.returned', { ref: returned.ref })}</Alert>}
      <section className="rounded-xl border border-line bg-surface p-4">
        <JewelPicker
          loanId={view.loan.id} jewels={jewels} initial={returned ? returned.data.jewelIds.filter((x) => jewels.some((j) => j.id === x)) : []}
          resubmit={returned ? { requestId: returned.id, version: returned.version, ref: returned.ref } : null}
        />
      </section>
    </div>
  );
}
