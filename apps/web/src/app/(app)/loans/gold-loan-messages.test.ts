// Owner: 3a track F. Every goldLoan message the loan screens ask for exists: the literal keys in the source, and every
// value of the enums the screens turn into keys (a missing key shows the raw key to staff and is not a type error).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  ACCRUAL_LINE_KINDS, ALLOCATION_BUCKETS, ANNUAL_TO_DAILY, APPRAISAL_STATUSES, BEST_FIT_RULES, CHECKLIST_STATUSES, DAY_COUNT_RULES,
  DOCUMENT_TYPES, FIRST_STUB_CYCLES, GOLD_LOT_LOCATIONS, GOLD_LOT_STATUSES, INELIGIBLE_REASONS, INTEREST_BASES, INTEREST_DUE_CYCLE_KINDS,
  LOAN_EVENT_KINDS, LOAN_STATUSES, MONTH_COUNTING_RULES, MONTHLY_TO_DAILY, PART_MONTH_APPLIES_ON, PART_MONTH_CHARGES, PENAL_BASES,
  PENAL_FROM, PENAL_START_RULES, PURITY_TEST_METHODS, ROUNDING_MODES, ROUNDING_SCOPES, ROUNDING_TIE_BREAKS,
 FLAGGED_LOAN_RISK_FLAGS } from '@mmgc/domain';
import type { AccrualProblem, JourneyRateCheck } from '@mmgc/lending';
import { messages } from '@/i18n/messages';
import { CHOICE_STEPS, JOURNEY_STEPS } from './new/journey-model';

const goldLoan = messages.goldLoan as unknown as Record<string, unknown>;
const has = (tree: unknown, key: string) =>
  key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), tree) !== undefined;

/** The files whose `t` is the goldLoan translator. */
const FILES = [
  'new/journey-stepper.tsx', 'new/actions.ts', 'new/page.tsx', 'new/views.tsx', 'new/choice-steps.tsx', 'new/journey-forms.tsx',
  'page.tsx', 'loan-sections.tsx', 'scheme-rule-rows.ts', '[id]/page.tsx', '[id]/file-response.ts', '[id]/explain-drawer.tsx',
];
const read = (f: string) => readFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), 'utf8');

/** The first argument of every `t(…)` call. */
function firstArgs(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/(?<![\w.])t\(/g)) {
    let depth = 0;
    let i = m.index + 2;
    const start = i;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '(' || c === '{' || c === '[') depth++;
      else if (c === ')' || c === '}' || c === ']') {
        if (depth === 0) break;
        depth--;
      } else if (c === ',' && depth === 0) break;
    }
    out.push(src.slice(start, i));
  }
  return out;
}

/**
 * Message keys written literally in a t() argument. A compared value (`=== 'MONTHLY_RATE' ?`) or a fallback inside a
 * template key (`${x ?? 'NOT_MARKED'}`, checked with its family below) is not one.
 */
function literalKeys(arg: string): string[] {
  const keys: string[] = [];
  for (const m of arg.matchAll(/(?<![=!]==\s*|\?\?\s*)(['`])([A-Za-z][\w.]*)\1(?!\s*\?)/g)) keys.push(m[2]!);
  return keys;
}

describe('goldLoan messages', () => {
  it('has every key the loan screens write literally', () => {
    const missing: string[] = [];
    for (const f of FILES) {
      const src = read(f);
      const keys = firstArgs(src).flatMap(literalKeys);
      // `(await getTranslations('goldLoan'))('…')` in the server actions.
      for (const m of src.matchAll(/getTranslations\('goldLoan'\)\)\('([\w.]+)'/g)) keys.push(m[1]!);
      for (const k of keys) if (!has(goldLoan, k)) missing.push(`${f}: ${k}`);
    }
    expect(missing).toEqual([]);
  });

  it('the scan finds the keys (guards the scan itself)', () => {
    expect(firstArgs(read('[id]/file-response.ts')).flatMap(literalKeys)).toEqual(['files.forbidden', 'files.notFound', 'files.failed']);
    expect(literalKeys(`c.interestBasis === 'MONTHLY_RATE' ? 'choice.ratePerMonth' : 'choice.ratePerYear'`)).toEqual(['choice.ratePerMonth', 'choice.ratePerYear']);
    expect(literalKeys("`checklistStatus.${s ?? 'NOT_MARKED'}`")).toEqual([]);
  });

  it('has a message for every value the screens turn into a key', () => {
    const rate: Record<JourneyRateCheck['state'], true> = { OK: true, LAST_DAY: true, TOO_OLD: true, NOT_SET: true, REVISED: true };
    const problem: Record<AccrualProblem, true> = { NOT_BOOKABLE: true, SCHEME_NOT_ASSIGNED: true, IMPORT_ANCHOR: true, EVENTS: true, UNAVAILABLE: true };
    const families: Record<string, readonly string[]> = {
      rate: Object.keys(rate),
      'loan.problems': Object.keys(problem),
      flagged: ['WARN', 'BLOCK', 'UNSET'],
      'flagged.flags': FLAGGED_LOAN_RISK_FLAGS,
      'loan.lineKinds': ACCRUAL_LINE_KINDS,
      steps: JOURNEY_STEPS,
      'choice.steps': CHOICE_STEPS,
      'choice.titles': CHOICE_STEPS,
      'appraisal.notReady': APPRAISAL_STATUSES.filter((s) => s !== 'COMPLETED'),
      ineligible: INELIGIBLE_REASONS,
      bestFit: BEST_FIT_RULES,
      checklistStatus: CHECKLIST_STATUSES,
      documentTypes: DOCUMENT_TYPES,
      eventKinds: LOAN_EVENT_KINDS,
      lotStatus: GOLD_LOT_STATUSES,
      lotLocation: GOLD_LOT_LOCATIONS,
      testMethod: PURITY_TEST_METHODS,
      loanStatus: LOAN_STATUSES,
      problems: ['chooseScheme', 'chooseEligible', 'reasonNeeded', 'amountInvalid', 'amountPositive', 'amountAboveEligible', 'amountBelowMin', 'amountAboveMax', 'documentNeeded'],
      ruleValues: [
        ...DAY_COUNT_RULES, ...MONTHLY_TO_DAILY, ...ANNUAL_TO_DAILY, ...MONTH_COUNTING_RULES, ...PART_MONTH_CHARGES, ...PART_MONTH_APPLIES_ON,
        ...PENAL_BASES, ...PENAL_START_RULES, ...PENAL_FROM, ...INTEREST_DUE_CYCLE_KINDS.filter((k) => k !== 'DAYS'), ...FIRST_STUB_CYCLES,
        ...ROUNDING_MODES, ...ROUNDING_TIE_BREAKS, ...ROUNDING_SCOPES, ...ALLOCATION_BUCKETS, ...INTEREST_BASES,
      ],
    };
    const missing = Object.entries(families).flatMap(([prefix, values]) => values.map((v) => `${prefix}.${v}`).filter((k) => !has(goldLoan, k)));
    expect(missing).toEqual([]);
  });

  it('formats the gold-rate messages with their values', () => {
    const t = createTranslator({ locale: 'en', messages, namespace: 'goldLoan', onError: (e) => { throw e; } });
    expect(t('rate.OK', { date: '30 Nov 2026', lastDay: '1 Dec 2026' })).toBe('Valued at the gold rate of 30 Nov 2026. A loan can be booked on this rate until 1 Dec 2026.');
    expect(t('rate.TOO_OLD', { date: '27 Nov 2026', days: 1 })).toMatch(/more than 1 day ago: too old/);
    expect(t('rate.REVISED', { date: '30 Nov 2026', purities: '916' })).toMatch(/later approval changed that day’s 916 rate: a loan cannot be booked/);
    expect(t('files.failed', { ref: 'AB12CD34' })).toMatch(/quote reference AB12CD34\.$/);
  });
});
