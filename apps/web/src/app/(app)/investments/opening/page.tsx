// Stage 7 · D4: /investments/opening — investments running at go-live: Investment enters each from the old register (per
// investor), Accounts confirms it on the investment's page. Lists those waiting for confirmation.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { PAYOUT_FREQUENCIES, formatINR } from '@mmgc/domain';
import { listInvestments, listInvestors } from '@mmgc/funding';
import { can, getSetting } from '@mmgc/platform';
import { Alert, PageHeader, Select } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { OpeningInvestmentForm } from '../../investors/forms';

export const dynamic = 'force-dynamic';
const link = 'text-accent underline-offset-2 hover:underline';

export default async function OpeningInvestmentsPage({ searchParams }: { searchParams: Promise<{ investor?: string }> }) {
  const user = await requireUser({ permission: 'investors.view' });
  const o = await getTranslations('investors.opening');
  const db = getDb();
  const want = (await searchParams).investor;
  const [waiting, people, rule, terms] = await Promise.all([
    listInvestments(db, user.actor, { status: ['RECORDED'], opening: true }), listInvestors(db, user.actor),
    getSetting(db, 'investments.openingInterestFrom'), getSetting(db, 'investments.terms'),
  ]);
  const ready = people.filter((v) => v.status === 'ACTIVE');
  const chosen = ready.find((v) => v.id === want);
  const mayEnter = can(user.actor, 'investments.record');
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={o('title')} subtitle={o('subtitle')} />
      <Link className={`${link} text-sm`} href="/investments">{o('back')}</Link>
      {mayEnter && (rule === null || terms === null ? <Alert tone="warn">{o('settingsMissing')}</Alert> : (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="text-base font-semibold">{o('enterTitle')}</h2>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <Select name="investor" defaultValue={want ?? ''} aria-label={o('investor')}>
              <option value="" disabled>{o('chooseInvestor')}</option>
              {ready.map((v) => <option key={v.id} value={v.id}>{v.fullName} · {v.ref}</option>)}
            </Select>
            <button type="submit" className="min-h-11 rounded-lg border border-line px-3 text-sm">{o('choose')}</button>
          </form>
          {chosen && <OpeningInvestmentForm investorId={chosen.id} rule={rule} frequencies={PAYOUT_FREQUENCIES} />}
        </section>
      ))}
      <section className="space-y-2">
        <h2 className="text-base font-semibold">{o('waitingTitle')}</h2>
        {waiting.length === 0 ? <p className="text-sm text-muted">{o('noneWaiting')}</p> : (
          <ul className="space-y-1 text-sm">
            {waiting.map((i) => <li key={i.id}><Link className={link} href={`/investments/${i.id}`}>{i.ref}</Link> · {i.investorName} · {formatINR(i.amountPaise)} · {(i.rateBpsPerYear / 100).toFixed(2)} %</li>)}
          </ul>
        )}
      </section>
    </div>
  );
}
