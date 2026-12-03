// Stage 7 · A: one institution — approval, flag, stop; its branches (each served from one MMGC branch, with its own
// custody location) and every rate-card version (the Banker proposes, an MD approves or rejects).
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { getInstitution, type InstitutionDetail, type RateCardView } from '@mmgc/funding';
import { NotFoundError, can, listBranches } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { AddBranchForm, DecideRateCardForm, InstitutionDecisionForm, RateCardForm } from '../../forms';

export const dynamic = 'force-dynamic';
const card = 'space-y-3 rounded-xl border border-line bg-surface p-4';
const pct = (bps: number) => `${bps / 100} %`;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ permission: 'institutions.view' });
  const { id } = await params;
  const db = getDb();
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  let d: InstitutionDetail;
  try { d = await getInstitution(db, user.actor, id, today); } catch (e) { if (e instanceof NotFoundError) notFound(); throw e; }
  const t = await getTranslations('funding');
  const branches = (await listBranches(db, { activeOnly: true })).filter((b) => can(user.actor, 'institutions.manage', { branchId: b.id }));
  const me = user.actor.staffId;
  const terms = (c: RateCardView) => {
    const x = c.terms;
    const valuation = x.valuation.method === 'PERCENT_OF_VALUE' ? t('card.lineValuePct', { pct: pct(x.valuation.percentBps) })
      : Object.entries(x.valuation.perGramPaise).map(([p, v]) => t('card.linePerGram', { purity: p, amount: formatINR(BigInt(v)) })).join(' · ');
    return [
      valuation,
      t('card.lineInterest', { pct: pct(x.interest.rateBpsPerYear), method: t(`card.interest.${x.interest.method}`), days: x.interest.minimumDays }),
      t('card.lineLimits', { min: formatINR(BigInt(x.minPerPledgePaise)), max: x.maxPerPledgePaise ? formatINR(BigInt(x.maxPerPledgePaise)) : '—', person: x.perPersonCapPaise ? formatINR(BigInt(x.perPersonCapPaise)) : '—' }),
      t('card.lineTenures', { days: x.tenuresDays.join(', ') }),
      t('card.lineCharges', { penal: pct(x.penalRateBpsPerYear), other: formatINR(BigInt(x.otherChargesPaise)), early: pct(x.earlyReleaseChargeBps), part: x.partRelease ? t('card.yes') : t('card.no') }),
      t('card.lineTimes', { pledge: x.latestPledgeTime, release: x.latestReleaseTime }),
      x.marginRule ? t('card.lineMargin', { ltv: pct(x.marginRule.maxLoanToValueBps), days: x.marginRule.topUpDays, action: t(`card.marginActions.${x.marginRule.ifNotMet}`) }) : t('card.noMargin'),
      x.refusedJewels.length ? t('card.lineRefused', { list: x.refusedJewels.join(', ') }) : null,
    ].filter(Boolean) as string[];
  };
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={d.name} subtitle={`${t(`institution.types.${d.type}`)}${d.registrationNo ? ` · ${d.registrationNo}` : ''}`} />
      <div className="flex flex-wrap gap-2">
        <Badge tone={d.status === 'ACTIVE' ? 'ok' : d.status === 'STOPPED' ? 'danger' : 'warn'}>{t(`institutionStatus.${d.status}`)}</Badge>
        {d.flag !== 'NORMAL' && <Badge tone={d.flag === 'PREFERRED' ? 'ok' : 'danger'}>{t(`institution.flags.${d.flag}`)}</Badge>}
      </div>
      <p className="text-sm text-muted">{t('institution.proposedBy', { name: d.createdByName })}{d.approvedByName ? ` · ${t('institution.approvedBy', { name: d.approvedByName })}` : ''}</p>
      {d.status === 'STOPPED' && d.stopReason && <p className="text-sm text-danger">{t('institution.stoppedLine', { reason: d.stopReason })}</p>}

      <section className={card}>
        <h2 className="text-base font-semibold">{t('institution.decisions')}</h2>
        <div className="flex flex-wrap gap-6">
          {d.can.approve && d.status === 'PROPOSED' && d.createdBy !== me && <InstitutionDecisionForm institutionId={d.id} what="approve" />}
          {d.can.approve && d.status === 'STOPPED' && d.approvedByName && <InstitutionDecisionForm institutionId={d.id} what="restart" />}
          {d.can.approve && d.status !== 'STOPPED' && <InstitutionDecisionForm institutionId={d.id} what="flag" flag={d.flag} />}
          {d.can.stop && d.status !== 'STOPPED' && <InstitutionDecisionForm institutionId={d.id} what="stop" />}
        </div>
      </section>

      {d.branches.map((b) => (
        <section key={b.id} className={card}>
          <h2 className="text-base font-semibold">{b.name} · {b.town}</h2>
          <p className="text-sm text-muted">{t('institution.servedFrom', { branch: b.mmgcBranchName })}{b.contactName || b.contactPhone ? ` · ${[b.contactName, b.contactPhone].filter(Boolean).join(' ')}` : ''}</p>
          {b.rateCards.length === 0 ? <p className="text-sm text-muted">{t('card.none')}</p> : (
            <ul className="space-y-3">
              {b.rateCards.map((c) => (
                <li key={c.id} className="space-y-1 rounded-lg border border-line p-3 text-sm">
                  <p className="font-medium">{t('card.version', { v: c.version, date: c.effectiveFrom })}{' '}
                    <Badge tone={c.inForce ? 'ok' : c.state === 'REJECTED' ? 'danger' : c.state === 'PROPOSED' ? 'warn' : 'neutral'}>{c.inForce ? t('card.inForce') : t(`card.state.${c.state}`)}</Badge></p>
                  <ul className="list-disc pl-5 text-muted">{terms(c).map((l) => <li key={l}>{l}</li>)}</ul>
                  <p className="text-xs text-muted">{t('card.proposedBy', { name: c.proposedByName })}{c.decidedByName ? ` · ${t('card.decidedBy', { name: c.decidedByName })}` : ''}{c.rejectReason ? ` · ${c.rejectReason}` : ''}</p>
                  {c.note && <p className="text-xs">{c.note}</p>}
                  {c.state === 'PROPOSED' && d.can.approve && c.proposedBy !== me && <DecideRateCardForm institutionId={d.id} rateCardId={c.id} />}
                </li>
              ))}
            </ul>
          )}
          {d.can.manage && d.status !== 'STOPPED' && (
            <details><summary className="cursor-pointer text-sm font-medium">{t('card.newVersion')}</summary><div className="pt-3"><RateCardForm institutionId={d.id} branchId={b.id} today={today} /></div></details>
          )}
        </section>
      ))}

      {d.can.manage && d.status !== 'STOPPED' && branches.length > 0 && (
        <section className={card}>
          <h2 className="text-base font-semibold">{t('institution.addBranchTitle')}</h2>
          <AddBranchForm institutionId={d.id} branches={branches.map((b) => ({ id: b.id, name: b.name }))} />
        </section>
      )}
    </div>
  );
}
