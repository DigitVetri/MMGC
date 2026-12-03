// Stage 7 · B2b: /funding/pledges/opening — pledges running at go-live (DV 7.356–7.360). The Banker lists each from the old
// register with the institution's statement (the statement wins); Accounts confirms; the OH signs any differences; an MD
// signs it off — then it is a pledge like any other, its gold at the institution.
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listPledgeOpenings, pledgeFormOptions, pledgeOpeningLoanChoices } from '@mmgc/funding';
import { can } from '@mmgc/platform';
import { Alert, Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { OpeningDecision, RegisterOpeningForm, RejectOpeningForm } from '../../pledge-forms';

export const dynamic = 'force-dynamic';
const link = 'inline-flex min-h-11 items-center font-medium text-accent underline-offset-2 hover:underline';
const tone = (s: string) => (s === 'SIGNED_OFF' ? 'ok' : s === 'REJECTED' ? 'neutral' : 'warn') as 'ok' | 'neutral' | 'warn';
const g = (mg: number) => (mg / 1000).toFixed(3);

export default async function Page() {
  const user = await requireUser({ permission: 'pledges.view' });
  const a = user.actor;
  const t = await getTranslations('funding.pledgeOpening');
  const tc = await getTranslations('funding.card');
  const db = getDb();
  const rows = await listPledgeOpenings(db, a);
  const mayList = can(a, 'pledges.manage');
  const [opts, loans] = mayList ? await Promise.all([pledgeFormOptions(db, a), pledgeOpeningLoanChoices(db, a)]) : [null, []];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Link href="/funding/pledges" className={link}>{t('back')}</Link>
      {rows.length === 0 && <p className="text-sm text-muted">{t('empty')}</p>}
      {rows.map((o) => {
        const mine = o.registeredBy === a.staffId || o.confirmedBy === a.staffId;
        return (
          <section key={o.id} className="space-y-3 rounded-xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-ink">{t('heading', { no: o.institutionPledgeNo, institution: `${o.institutionName} · ${o.branchName}` })}</h2>
              <Badge tone={tone(o.status)}>{t(`status.${o.status}`)}</Badge>
            </div>
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              <div><dt className="inline text-muted">{t('member')}: </dt><dd className="inline">{o.memberName} ({o.memberRef})</dd></div>
              <div><dt className="inline text-muted">{t('amount')}: </dt><dd className="inline">{formatINR(o.amountPaise)}</dd></div>
              <div><dt className="inline text-muted">{t('ratePct')}: </dt><dd className="inline">{(o.rateBpsPerYear / 100).toFixed(2)} % · {tc(`interest.${o.interestMethod}`)} · {t('minDays', { n: o.minimumDays })}</dd></div>
              <div><dt className="inline text-muted">{t('dates')}: </dt><dd className="inline">{t('datesValue', { receipt: o.receiptDate, due: o.dueDate, goLive: o.goLiveDate })}</dd></div>
              <div><dt className="inline text-muted">{t('accrued')}: </dt><dd className="inline">{formatINR(o.accruedPaise)}</dd></div>
              <div><a className={link} href={`/funding/files?opening=${o.id}`} target="_blank" rel="noreferrer">{t('viewStatement')}</a></div>
            </dl>
            <ul className="space-y-1 text-sm">
              {o.lines.map((l) => <li key={l.loanId}>{t('lineValue', { subHead: l.subHead, name: l.customerName, gross: g(l.grossMg), net: g(l.netMg) })}</li>)}
            </ul>
            {o.differences && <Alert tone="warn">{t('differencesValue', { text: o.differences })} {o.differencesSigned ? t('differencesSigned') : ''}</Alert>}
            {o.registerNote && <p className="text-sm text-muted">{o.registerNote}</p>}
            {o.rejectReason && <p className="text-sm text-muted">{t('rejectedBecause', { reason: o.rejectReason })}</p>}
            {o.pledgeRef && <Link href={`/funding/pledges/${o.id}`} className={link}>{t('openPledge', { ref: o.pledgeRef })}</Link>}
            {o.status === 'REGISTERED' && can(a, 'pledges.receipt.confirm') && o.registeredBy !== a.staffId && (
              <div className="flex flex-wrap gap-4"><OpeningDecision openingId={o.id} version={o.version} step="confirm" /><RejectOpeningForm openingId={o.id} version={o.version} /></div>
            )}
            {o.status === 'CONFIRMED' && o.differences && !o.differencesSigned && can(a, 'pledges.opening.differences') && (
              <OpeningDecision openingId={o.id} version={o.version} step="differences" />
            )}
            {o.status === 'CONFIRMED' && (!o.differences || o.differencesSigned) && can(a, 'pledges.opening.signoff') && !mine && (
              <div className="flex flex-wrap gap-4"><OpeningDecision openingId={o.id} version={o.version} step="signOff" /><RejectOpeningForm openingId={o.id} version={o.version} /></div>
            )}
          </section>
        );
      })}
      {mayList && opts && (
        <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold text-ink">{t('newTitle')}</h2>
          {loans.length === 0 || opts.members.length === 0 || opts.institutionBranches.length === 0 ? <p className="text-sm text-muted">{t('noOptions')}</p> : (
            <RegisterOpeningForm
              openingId={randomUUID()}
              members={opts.members.map((m) => ({ id: m.id, label: `${m.ref} · ${m.name}` }))}
              institutionBranches={opts.institutionBranches.map((b) => ({ id: b.id, label: b.label }))}
              loans={loans.map((l) => ({ id: l.id, label: `${l.subHead} · ${l.customerName}` }))}
            />
          )}
        </section>
      )}
    </div>
  );
}
