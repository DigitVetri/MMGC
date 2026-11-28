import { describe, expect, it } from 'vitest';
import { parseStoredSchemeConfig, type SchemeConfig } from '@mmgc/domain';
import { EMPTY_STATE, buildConfig, editorFieldOf, stateFromStored, visibleFields, type EditorState } from './scheme-editor-model';

const purities = [{ ppt: 916 }, { ppt: 750 }];

/** Every rule chosen: 3% a month ÷ 30, no part month, ₹… */
const full = (over: Partial<EditorState> = {}): EditorState => ({
  ...EMPTY_STATE,
  interestBasis: 'MONTHLY_RATE', rate: '3', monthlyToDaily: 'DIV_30', partMonth: 'OFF', minimumDays: '15', graceDays: '7', penalRate: '2',
  penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE', penalFrom: 'GRACE_END', dueKind: 'DAYS', dueDays: '30',
  roundingMode: 'RUPEE', roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocation: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  tenureUnit: 'DAYS', tenureCount: '365', maxLtv: '75', lpg: { '916': '6,500' }, ...over,
});

describe('scheme editor model', () => {
  it('nothing is preselected: an empty form asks for every money choice', () => {
    const r = buildConfig(EMPTY_STATE, 'GOLD', purities);
    expect(r.config).toBeNull();
    expect(Object.keys(r.errors).sort()).toEqual(
      ['allocation', 'dueKind', 'graceDays', 'interestBasis', 'maxLtv', 'minimumDays', 'penalRate', 'rate', 'roundingApplies', 'roundingMode', 'tenureCount', 'tenureUnit'].sort(),
    );
  });

  it('builds a valid v2 config when every visible choice is made', () => {
    const r = buildConfig(full(), 'GOLD', purities);
    expect(r.errors).toEqual({});
    expect(r.config).toMatchObject({
      schemaVersion: 2, rateBps: 300, monthlyToDaily: 'DIV_30', annualToDaily: null, partMonthAsFull: null, monthCounting: null,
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
    const built = buildConfig(full({ minAmount: '10,000', maxAmount: '5,00,000.50' }), 'GOLD', purities).config!;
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
      rate: '2.75', monthlyToDaily: '', penalStart: '', penalFrom: '', monthCounting: '', dueKind: '', roundingTieBreak: '', roundingApplies: '',
      allocation: ['', '', ''], penalBasis: 'OVERDUE_INTEREST', roundingMode: 'RUPEE', partMonth: 'OFF', tenureUnit: 'MONTHS', tenureCount: '12',
      lpg: { '916': '6500' },
    });
    expect(Object.keys(buildConfig(s, 'GOLD', purities).errors).sort()).toEqual(
      ['allocation', 'dueKind', 'monthCounting', 'monthlyToDaily', 'penalFrom', 'penalStart', 'roundingApplies', 'roundingTieBreak'],
    );
  });

  it('non-gold loans need an EMI method and no loan per gram', () => {
    const r = buildConfig(full({ maxLtv: '', lpg: {} }), 'BIKE', purities);
    expect(Object.keys(r.errors)).toEqual(['emiMethod']);
    expect(buildConfig(full({ maxLtv: '', lpg: {}, emiMethod: 'FLAT' }), 'BIKE', purities).config).toMatchObject({ emiMethod: 'FLAT', maxLtvBps: null });
  });
});
