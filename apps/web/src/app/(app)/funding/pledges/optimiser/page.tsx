// Stage 7 · C: /funding/pledges/optimiser — ask for an amount and how long it is needed: the best plan and alternatives
// with their cost and why (each pledge opens the proposal form filled in); the morning's release / move
// recommendations with the saving, dismissed with a reason; the saving given up this month (DV 7.088–7.092, 7.160–7.165).
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR, parseRupees } from '@mmgc/domain';
import { listRecommendations, planFunding, type FundingPlan } from '@mmgc/funding';
import { can, getSetting } from '@mmgc/platform';
import { Badge, Button, Field, Input, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DismissRecommendationForm } from '../../pledge-forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const link = 'text-accent underline-offset-2 hover:underline';
const rupees = (p: bigint) => `${p / 100n}.${String(p % 100n).padStart(2, '0')}`;
const pct = (bps: number) => (bps / 100).toFixed(2);

export default async function OptimiserPage({ searchParams }: { searchParams: Promise<{ amount?: string; days?: string }> }) {
  const user = await requireUser({ permission: 'pledges.view' });
  const t = await getTranslations('funding.optimiser');
  const db = getDb();
  const q = await searchParams;
  const mayPlan = can(user.actor, 'pledges.optimiser');
  const rules = await getSetting(db, 'optimiser.rules');
  let plan: FundingPlan | null = null;
  let askError: string | null = null;
  if (mayPlan && q.amount) {
    try {
      const paise = parseRupees(q.amount);
      plan = await planFunding(db, user.actor, { shortfallPaise: paise.toString(), neededDays: Math.max(1, Math.min(3650, Number(q.days) || 90)) });
    } catch {
      askError = t('askError');
    }
  }
  const recs = await listRecommendations(db, user.actor);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />

      {mayPlan && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('askTitle')}</h2>
          <form method="get" className="grid items-end gap-4 sm:grid-cols-[1fr_1fr_auto]">
            <Field label={t('amount')} htmlFor="op-amount"><Input id="op-amount" name="amount" inputMode="decimal" required defaultValue={q.amount ?? ''} /></Field>
            <Field label={t('days')} htmlFor="op-days"><Input id="op-days" name="days" type="number" min={1} max={3650} required defaultValue={q.days ?? '90'} /></Field>
            <Button type="submit">{t('plan')}</Button>
          </form>
          <p className="text-xs text-muted">{t('rulesLine', { buffer: pct(rules.bufferBps), unknown: pct(rules.unknownValuationBps), soon: rules.closingSoonDays })}</p>
          {askError && <p className="text-sm text-danger" role="alert">{askError}</p>}
          {plan && !plan.ok && (
            <div className="space-y-1 text-sm" role="status">
              <p className="font-medium">{t('noPlan', { target: formatINR(plan.target) })}</p>
              <ul className="list-disc pl-5">{plan.blockedBy.map((b) => <li key={b}>{b}</li>)}</ul>
            </div>
          )}
          {plan?.ok && (
            <div className="space-y-4">
              <p className="text-sm">{t('target', { target: formatINR(plan.target) })}</p>
              {plan.plans.map((p, i) => (
                <article key={i} className="space-y-2 rounded-lg border border-line p-3">
                  <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    {i === 0 ? t('best') : t('alternative', { n: i })}
                    <Badge tone={i === 0 ? 'ok' : 'neutral'}>{t('costBadge', { cost: formatINR(p.costPaise) })}</Badge>
                  </h3>
                  <p className="text-xs text-muted">{t('why', { cost: formatINR(p.costPaise), soon: p.closingSoonLots, pledges: p.pledges.length, avoid: p.avoidPledges })}</p>
                  <ul className="space-y-2 text-sm">
                    {p.pledges.map((x, j) => {
                      const href = `/funding/pledges/new?member=${x.memberId}&ib=${x.institutionBranchId}&lots=${x.lotIds.join(',')}&amount=${rupees(x.amountPaise)}&tenure=${x.tenureDays}`;
                      return (
                        <li key={j} className="space-y-1 border-t border-line pt-2">
                          <p>{t('pledgeLine', { amount: formatINR(x.amountPaise), member: x.memberName, institution: x.institution, pct: pct(x.rateBpsPerYear), days: x.tenureDays, cost: formatINR(x.costPaise) })}
                            {x.preference !== 'NORMAL' && <> <Badge tone={x.preference === 'PREFERRED' ? 'ok' : 'warn'}>{t(`pref_${x.preference}`)}</Badge></>}</p>
                          <p className="text-muted">{x.lotIds.map((id) => { const l = plan.lots[id]; return l ? `${l.lotNo} (${(l.netMg / 1000).toFixed(3)} g, ${l.who === 'STOCK' ? t('stock') : l.who})` : id; }).join(' · ')}</p>
                          {can(user.actor, 'pledges.manage') && <Link className={link} href={href}>{t('usePledge')}</Link>}
                        </li>
                      );
                    })}
                  </ul>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      <section className={card}>
        <h2 className="text-base font-semibold">{t('recsTitle')}</h2>
        <p className="text-xs text-muted">{rules.keepInBankPaise === null ? t('reserveNotSet') : t('reserveLine', { keep: formatINR(BigInt(rules.keepInBankPaise)), min: formatINR(BigInt(rules.minMonthlySavingPaise)) })}</p>
        {recs.open.length === 0 ? <p className="text-sm text-muted">{t('noRecs')}</p> : (
          <ul className="space-y-3 text-sm">
            {recs.open.map((r) => (
              <li key={r.id} className="space-y-2 border-t border-line pt-2">
                <p>
                  {r.kind === 'MOVE'
                    ? t('moveLine', { ref: r.ref, institution: r.institution, pct: pct(r.rateBps), to: r.toInstitution ?? '', toPct: pct(r.toRateBps ?? 0), saving: formatINR(r.monthlySavingPaise) })
                    : t(r.kind === 'CLOSING_RELEASE' ? 'closingLine' : 'releaseLine', { cash: formatINR(r.cashNeededPaise), ref: r.ref, pct: pct(r.rateBps), saving: formatINR(r.monthlySavingPaise) })}
                  {' '}<Link className={link} href={`/funding/pledges/${r.pledgeId}`}>{t('open')}</Link>
                </p>
                <p className="text-xs text-muted">{t('since', { date: r.runDate })}</p>
                {mayPlan && <DismissRecommendationForm recommendationId={r.id} />}
              </li>
            ))}
          </ul>
        )}
        <p className="border-t border-line pt-2 text-sm">{t('lost', { amount: formatINR(recs.lostMonthlyPaise), n: recs.dismissed.length })}</p>
        {recs.dismissed.length > 0 && (
          <ul className="space-y-1 text-xs text-muted">{recs.dismissed.map((r) => <li key={r.id}>{r.ref} · {t(`kind_${r.kind}`)} · {formatINR(r.monthlySavingPaise)} · {r.dismissReason}</li>)}</ul>
        )}
      </section>
    </div>
  );
}
