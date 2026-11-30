import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { parseStoredSchemeConfig, type SchemeConfigV2 } from '@mmgc/domain';
import { TEST_SCHEME_CONFIG_V2 } from '@mmgc/db/testing';
import { messages } from '@/i18n/messages';
import { schemeRuleRows, type GoldLoanT } from './scheme-rule-rows';

const t = createTranslator({ locale: 'en', messages, namespace: 'goldLoan', onError: (e) => { throw e; } }) as unknown as GoldLoanT;
const config = (over: object = {}): SchemeConfigV2 => {
  const p = parseStoredSchemeConfig({ ...TEST_SCHEME_CONFIG_V2, ...over });
  if (p.assumed.length > 0) throw new Error(`test config not bookable: ${p.assumed.join(', ')}`);
  return p.config;
};
const rows = (c: SchemeConfigV2) => Object.fromEntries(schemeRuleRows(c, t));

describe('scheme rules in plain words', () => {
  it('shows the rules of a scheme version, including which days are charged', () => {
    expect(rows(config())).toMatchObject({
      'Interest rate': '3% a month',
      'Days charged': 'the loan day, not the closing day',
      'Daily interest': 'monthly rate ÷ 30 per day',
      'Months counted': 'calendar months from the loan date',
      'Part month': 'Off',
      'Interest falls due': 'Every month on the loan day',
      'Rounding': 'to the paisa · halves round up · each line',
      'Payments go to': 'interest → penal → the principal',
    });
  });
  it('shows how a part month is charged and when, and the first part month’s due date (track A’s four rules)', () => {
    const r = rows(config({
      dayCount: 'BOTH_DAYS_CHARGED', partMonthAsFull: { thresholdDays: 15 }, partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS',
      partMonthAppliesOn: 'CLOSING_ONLY', interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: 'FOLD_INTO_NEXT',
    }));
    expect(r['Days charged']).toBe('both the loan day and the closing day');
    expect(r['Part month']).toBe('Counts as a full month from 15 days · charged for the days to the month’s end · only when the loan is closed');
    expect(r['Interest falls due']).toBe('At each month end · the first part month is added to the next month');
  });
});
