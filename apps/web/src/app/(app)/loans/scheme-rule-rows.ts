// Owner: 3a track F. A pinned scheme version's rules in plain words (loan page "Scheme rules"); pure, so it is unit-tested.
import { formatBps, formatINR, type SchemeConfigV2 } from '@mmgc/domain';

/** The `goldLoan` translator (next-intl), as far as this needs it. */
export type GoldLoanT = (key: string, values?: Record<string, string | number>) => string;

export function schemeRuleRows(c: SchemeConfigV2, t: GoldLoanT): [string, string][] {
  const v = (x: string | null) => (x === null ? t('rules.none') : t(`ruleValues.${x}`));
  const money = (p: string | null) => (p === null ? t('rules.noLimit') : formatINR(BigInt(p)));
  const join = (parts: (string | null)[]) => parts.filter((p): p is string => p !== null).join(' · ');
  const due = join([
    c.interestDueCycle.kind === 'DAYS' ? t('rules.everyDays', { days: c.interestDueCycle.days }) : v(c.interestDueCycle.kind),
    c.firstStubCycle ? v(c.firstStubCycle) : null,
  ]);
  return [
    [t('rules.rate'), t(c.interestBasis === 'MONTHLY_RATE' ? 'choice.ratePerMonth' : 'choice.ratePerYear', { rate: formatBps(c.rateBps) })],
    [t('rules.dayCount'), v(c.dayCount)],
    [t('rules.toDaily'), v(c.interestBasis === 'MONTHLY_RATE' ? c.monthlyToDaily : c.annualToDaily)],
    [t('rules.monthCounting'), v(c.monthCounting)],
    [t('rules.partMonth'), c.partMonthAsFull
      ? join([
        t('rules.partMonthOn', { days: c.partMonthAsFull.thresholdDays }),
        c.partMonthCharge ? v(c.partMonthCharge) : null,
        c.partMonthAppliesOn ? v(c.partMonthAppliesOn) : null,
        c.partMonthAfterByDays ? v(c.partMonthAfterByDays) : null,
      ])
      : t('rules.off')],
    [t('rules.minimumDays'), t('rules.days', { days: c.minimumDays })],
    [t('rules.graceDays'), t('rules.days', { days: c.graceDays })],
    [t('rules.penal'), c.penalRateBps === 0
      ? t('rules.noPenal')
      : t('rules.penalRate', { rate: formatBps(c.penalRateBps), basis: v(c.penalBasis), start: v(c.penalStart), from: v(c.penalFrom) })],
    [t('rules.dueCycle'), due],
    [t('rules.rounding'), join([v(c.roundingMode), c.roundingTieBreak ? v(c.roundingTieBreak) : null, v(c.roundingApplies)])],
    [t('rules.allocation'), c.allocationOrder.map((b) => v(b)).join(' → ')],
    [t('rules.perGram'), Object.entries(c.loanPerGramPaise).map(([p, a]) => `${p}: ${formatINR(BigInt(a))}`).join(', ')],
    [t('rules.maxLtv'), c.maxLtvBps === null ? t('rules.none') : formatBps(c.maxLtvBps)],
    [t('rules.tenure'), t(c.tenure.unit === 'MONTHS' ? 'choice.tenureMonths' : 'choice.tenureDays', { count: c.tenure.count })],
    [t('rules.amounts'), `${money(c.minAmountPaise)} – ${money(c.maxAmountPaise)}`],
  ];
}
