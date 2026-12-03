import { describe, expect, it } from 'vitest';
import { parseStoredSchemeConfig, type SchemeConfig } from '@mmgc/domain';
import { EMPTY_STATE, buildConfig, editorFieldOf, stateFromStored, visibleFields, type EditorState } from './scheme-editor-model';

const purities = [{ ppt: 916 }, { ppt: 750 }];

/** Every rule chosen: 3% a month ÷ 30, no part month, ₹… */
const full = (over: Partial<EditorState> = {}): EditorState => ({
  ...EMPTY_STATE,
  interestBasis: 'MONTHLY_RATE', rate: '3', dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30', partMonth: 'OFF', minimumDays: '15', graceDays: '7', penalRate: '2',
  penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'GRACE_END', dueKind: 'DAYS', dueDays: '30',
  roundingMode: 'RUPEE', roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocation: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  tenureUnit: 'DAYS', tenureCount: '365', maxLtv: '75', lpg: { '916': '6,500' }, ...over,
});

describe('scheme editor model', () => {
  it('nothing is preselected: an empty form asks for every money choice', () => {
    const r = buildConfig(EMPTY_STATE, 'GOLD', purities);
    expect(r.config).toBeNull();
    expect(Object.keys(r.errors).sort()).toEqual(
      ['allocation', 'dayCount', 'dueKind', 'graceDays', 'interestBasis', 'maxLtv', 'minimumDays', 'penalRate', 'rate', 'roundingApplies', 'roundingMode', 'tenureCount', 'tenureUnit'].sort(),
    );
  });

  it('builds a valid v2 config when every visible choice is made', () => {
    const r = buildConfig(full(), 'GOLD', purities);
    expect(r.errors).toEqual({});
    expect(r.config).toMatchObject({
      schemaVersion: 2, rateBps: 300, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30', annualToDaily: null, partMonthAsFull: null,
      partMonthCharge: null, partMonthAppliesOn: null, firstStubCycle: null, monthCounting: null,
      penalRateBps: 200, interestDueCycle: { kind: 'DAYS', days: 30 }, loanPerGramPaise: { '916': '650000' }, maxLtvBps: 7500,
    });
  });

  it('asks for the conditional choices only where they apply', () => {
    expect(Object.keys(buildConfig(full({ monthlyToDaily: '' }), 'GOLD', purities).errors)).toEqual(['monthlyToDaily']);
    expect(Object.keys(buildConfig(full({ penalBasis: '', penalStart: '', penalFrom: '' }), 'GOLD', purities).errors).sort()).toEqual(['penalBasis', 'penalFrom', 'penalStart']);
    // No penal: penal choices are not asked and are stored as null.
    const noPenal = buildConfig(full({ penalRate: '0', penalBasis: '', penalStart: '', penalFrom: '' }), 'GOLD', purities);
    expect(noPenal.config).toMatchObject({ penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null });
    // RUPEE_UP has no tie-break.
    expect(buildConfig(full({ roundingMode: 'RUPEE_UP', roundingTieBreak: '' }), 'GOLD', purities).config?.roundingTieBreak).toBeNull();
    expect(Object.keys(buildConfig(full({ roundingTieBreak: '' }), 'GOLD', purities).errors)).toEqual(['roundingTieBreak']);
    // Month counting is asked once months are counted (calendar conversion, part month, tenure in months, dues on the loan day).
    expect(visibleFields(full()).monthCounting).toBe(false);
    for (const over of [{ monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY' }, { partMonth: 'ON' }, { tenureUnit: 'MONTHS' }, { dueKind: 'MONTHLY_ON_LOAN_DAY' }] as const) {
      expect(visibleFields(full(over)).monthCounting).toBe(true);
      expect(buildConfig(full({ ...over, partMonthDays: '1' }), 'GOLD', purities).errors.monthCounting).toEqual({ code: 'monthCounting' });
    }
  });

  it('a part month counted as full asks when it applies, and how it is charged unless months are calendar months', () => {
    const on = full({ partMonth: 'ON', partMonthDays: '5', monthCounting: 'CALENDAR_FROM_LOAN_DATE' });
    expect(Object.keys(buildConfig(on, 'GOLD', purities).errors).sort()).toEqual(['partMonthAppliesOn', 'partMonthCharge']);
    const chosen = buildConfig({ ...on, partMonthAppliesOn: 'CLOSING_ONLY', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' }, 'GOLD', purities);
    expect(chosen.config).toMatchObject({ partMonthAsFull: { thresholdDays: 5 }, partMonthAppliesOn: 'CLOSING_ONLY', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' });
    const cal = { ...on, monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY' as const, partMonthAppliesOn: 'ANY_SETTLEMENT' as const, partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' as const };
    expect(visibleFields(cal).partMonthCharge).toBe(false);
    expect(buildConfig(cal, 'GOLD', purities).config?.partMonthCharge).toBeNull();
    // Off: neither is asked, both stored empty.
    expect(buildConfig(full({ partMonthAppliesOn: 'ANY_SETTLEMENT' }), 'GOLD', purities).config).toMatchObject({ partMonthAppliesOn: null, partMonthCharge: null });
  });

  it('money review I-2 (TBC with MMGC): one month at the monthly rate asks how it is charged after days charged by day — no default', () => {
    const on = full({ partMonth: 'ON', partMonthDays: '5', monthCounting: 'CALENDAR_FROM_LOAN_DATE', partMonthAppliesOn: 'ANY_SETTLEMENT', partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE' });
    expect(visibleFields(on).partMonthAfterByDays).toBe(true);
    expect(Object.keys(buildConfig(on, 'GOLD', purities).errors)).toEqual(['partMonthAfterByDays']);
    for (const rule of ['MONTH_COSTS_ONE_MONTH', 'DAYS_KEPT_PLUS_MONTHLY_SHARE'] as const) {
      const built = buildConfig({ ...on, partMonthAfterByDays: rule }, 'GOLD', purities).config!;
      expect(built.partMonthAfterByDays).toBe(rule);
      expect(buildConfig(stateFromStored({ config: built, upgradedFrom: null, assumed: [] }), 'GOLD', purities).config).toEqual(built);
    }
    // Asked nowhere else, and stored empty there even if chosen before the MD changed another rule.
    // Review C1: only at closing asks too (the payments before the closing charge by the day).
    const closing = { ...on, partMonthAppliesOn: 'CLOSING_ONLY' as const };
    expect(visibleFields(closing).partMonthAfterByDays).toBe(true);
    expect(Object.keys(buildConfig(closing, 'GOLD', purities).errors)).toEqual(['partMonthAfterByDays']);
    expect(buildConfig({ ...closing, partMonthAfterByDays: 'DAYS_KEPT_PLUS_MONTHLY_SHARE' }, 'GOLD', purities).config?.partMonthAfterByDays).toBe('DAYS_KEPT_PLUS_MONTHLY_SHARE');
    for (const other of [{ partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS' as const },
      { monthlyToDaily: 'CALENDAR_MONTH_THEN_DAILY' as const }, { partMonth: 'OFF' as const }]) {
      const s = { ...on, partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' as const, ...other };
      expect(visibleFields(s).partMonthAfterByDays).toBe(false);
      expect(buildConfig(s, 'GOLD', purities).config?.partMonthAfterByDays).toBeNull();
    }
  });

  it('a version saved before the I-2 rule existed shows it empty, for the MD to choose', () => {
    const chosen = buildConfig(full({ partMonth: 'ON', partMonthDays: '5', monthCounting: 'CALENDAR_FROM_LOAN_DATE', partMonthAppliesOn: 'ANY_SETTLEMENT',
      partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' }), 'GOLD', purities).config!;
    const stored = parseStoredSchemeConfig({ ...chosen, partMonthAfterByDays: undefined });
    expect(stored.config.partMonthAfterByDays).toBeNull();
    expect(stateFromStored(stored).partMonthAfterByDays).toBe('');
    expect(Object.keys(buildConfig(stateFromStored(stored), 'GOLD', purities).errors)).toEqual(['partMonthAfterByDays']);
  });

  it('dues at each month end ask how the first part month falls due', () => {
    const end = full({ dueKind: 'CALENDAR_MONTH_END', dueDays: '' });
    expect(Object.keys(buildConfig(end, 'GOLD', purities).errors)).toEqual(['firstStubCycle']);
    expect(buildConfig({ ...end, firstStubCycle: 'FOLD_INTO_NEXT' }, 'GOLD', purities).config).toMatchObject({ interestDueCycle: { kind: 'CALENDAR_MONTH_END' }, firstStubCycle: 'FOLD_INTO_NEXT' });
    expect(buildConfig(full({ firstStubCycle: 'OWN_CYCLE' }), 'GOLD', purities).config?.firstStubCycle).toBeNull();
  });

  it('warns when each day is rounded to a rupee (small loans pay much more)', () => {
    expect(visibleFields(full({ roundingApplies: 'PER_DAY', roundingMode: 'RUPEE' })).perDayRupeeWarning).toBe(true);
    expect(visibleFields(full({ roundingApplies: 'PER_DAY', roundingMode: 'RUPEE_UP' })).perDayRupeeWarning).toBe(true);
    expect(visibleFields(full({ roundingApplies: 'PER_DAY', roundingMode: 'PAISA' })).perDayRupeeWarning).toBe(false);
    expect(visibleFields(full({ roundingApplies: 'PER_BREAKDOWN_LINE', roundingMode: 'RUPEE' })).perDayRupeeWarning).toBe(false);
  });

  it('the yearly rate uses its own conversion and has no part month', () => {
    const r = buildConfig(full({ interestBasis: 'ANNUAL_RATE', rate: '18', monthlyToDaily: 'DIV_30', annualToDaily: 'DIV_365', partMonth: 'ON' }), 'GOLD', purities);
    expect(r.config).toMatchObject({ interestBasis: 'ANNUAL_RATE', monthlyToDaily: null, annualToDaily: 'DIV_365', partMonthAsFull: null });
  });

  it('the allocation order must use each bucket once', () => {
    expect(buildConfig(full({ allocation: ['INTEREST', 'INTEREST', 'PRINCIPAL'] }), 'GOLD', purities).errors.allocation).toEqual({ code: 'allocationTwice' });
  });

  it('schema problems are shown next to the field (dues on the loan day need calendar months)', () => {
    const r = buildConfig(full({ dueKind: 'MONTHLY_ON_LOAN_DAY', monthCounting: 'BLOCKS_OF_30_DAYS' }), 'GOLD', purities);
    expect(r.errors.dueKind).toEqual({ message: 'Interest due on the loan day each month counts calendar months; for every 30 days choose a cycle of 30 days' });
  });

  it('maps schema paths to editor fields', () => {
    expect(editorFieldOf('interestDueCycle.days')).toBe('dueDays');
    expect(editorFieldOf('allocationOrder.1')).toBe('allocation');
    expect(editorFieldOf('rateBps')).toBe('rate');
    expect(editorFieldOf('loanPerGramPaise.916')).toBe('loanPerGramPaise.916');
  });

  it('a saved v2 version fills the form and round-trips', () => {
    const built = buildConfig(full({ minAmount: '10,000', maxAmount: '5,00,000.50', dayCount: 'BOTH_DAYS_CHARGED', partMonth: 'ON', partMonthDays: '3',
      partMonthAppliesOn: 'CLOSING_ONLY', partMonthCharge: 'EXTEND_TO_MONTH_END_DAYS', monthCounting: 'BLOCKS_OF_30_DAYS' }), 'GOLD', purities).config!;
    expect(built).toBeTruthy();
    const again = buildConfig(stateFromStored({ config: built, upgradedFrom: null, assumed: [] }), 'GOLD', purities);
    expect(again.config).toEqual(built);
  });

  it('an upgraded v1 version leaves every assumed rule empty for the MD to choose', () => {
    const v1: SchemeConfig = {
      interestMethod: 'MONTHLY', rateBps: 275, monthCounting: 'CALENDAR', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7, penalRateBps: 200,
      penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '650000' }, emiMethod: null,
    };
    const s = stateFromStored(parseStoredSchemeConfig(v1));
    expect(s).toMatchObject({
      rate: '2.75', dayCount: '', monthlyToDaily: '', penalStart: '', penalFrom: '', monthCounting: '', dueKind: '', roundingTieBreak: '', roundingApplies: '',
      allocation: ['', '', ''], penalBasis: 'OVERDUE_INTEREST', roundingMode: 'RUPEE', partMonth: 'OFF', tenureUnit: 'MONTHS', tenureCount: '12',
      lpg: { '916': '6500' },
    });
    expect(Object.keys(buildConfig(s, 'GOLD', purities).errors).sort()).toEqual(
      ['allocation', 'dayCount', 'dueKind', 'monthCounting', 'monthlyToDaily', 'penalFrom', 'penalStart', 'roundingApplies', 'roundingTieBreak'],
    );
  });

  it('non-gold loans need an EMI method and no loan per gram', () => {
    const r = buildConfig(full({ maxLtv: '', lpg: {} }), 'BIKE', purities);
    expect(Object.keys(r.errors)).toEqual(['emiMethod']);
    expect(buildConfig(full({ maxLtv: '', lpg: {}, emiMethod: 'FLAT' }), 'BIKE', purities).config).toMatchObject({ emiMethod: 'FLAT', maxLtvBps: null });
  });
});

describe('provisional standard preset (answers 3.1–3.6, 1.1 — waiting for MMGC)', () => {
  it('fills only MMGC’s answered choices and keeps everything else as it was (never preselected: EMPTY_STATE has none)', async () => {
    const { EMPTY_STATE: empty, MMGC_STANDARD_PRESET: preset, withMmgcStandard: apply } = await import('./scheme-editor-model');
    for (const k of Object.keys(preset)) expect(JSON.stringify(empty[k as keyof typeof empty]), k).not.toBe(JSON.stringify(preset[k as keyof typeof preset]));
    const s = apply({ ...empty, rate: '3', graceDays: '7' });
    expect(s).toMatchObject({
      penalFrom: 'GRACE_END', monthCounting: 'CALENDAR_FROM_LOAN_DATE', dueKind: 'MONTHLY_ON_LOAN_DAY', roundingApplies: 'PER_STATEMENT',
      roundingTieBreak: 'HALF_EVEN', allocation: ['INTEREST', 'PENAL', 'PRINCIPAL'], rate: '3', graceDays: '7', interestBasis: '', roundingMode: '',
    });
  });
});
