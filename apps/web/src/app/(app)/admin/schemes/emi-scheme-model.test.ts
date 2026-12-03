import { describe, expect, it } from 'vitest';
import { TEST_EMI_SCHEME_CONFIG } from '@mmgc/db/testing';
import { emiSchemeConfigSchema } from '@mmgc/domain';
import { EMPTY_EMI_STATE, buildEmiConfig, emiEditorFieldOf, emiStateFromConfig, emiVisibleFields, type EmiEditorState } from './emi-scheme-model';

const full: EmiEditorState = {
  ...EMPTY_EMI_STATE, rate: '18', rateBasis: 'REDUCING_PER_ANNUM', tenureMin: '6', tenureMax: '36', emiDay: 'SAME_DAY_AS_DISBURSAL', firstEmi: 'ONE_MONTH_AFTER',
  brokenPeriod: 'NONE', roundingMode: 'RUPEE', roundingTieBreak: 'HALF_EVEN', residualOn: 'LAST_INSTALMENT', lateCharge: 'FIXED_PER_INSTALMENT',
  lateAmount: '500', lateGraceDays: '3', bounceCharge: 'NONE', foreclosureAfter: '0', foreclosureCharge: 'PERCENT_OF_OUTSTANDING', foreclosureRate: '2',
  foreclosureInterest: 'TO_FORECLOSURE_DATE', allocation: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmount: '', maxAmount: '5,00,000',
};

describe('EMI scheme editor model', () => {
  it('nothing is preselected: an empty editor names every required choice', () => {
    const r = buildEmiConfig(EMPTY_EMI_STATE);
    expect(r.config).toBeNull();
    expect(Object.keys(r.errors).sort()).toEqual([
      'allocation', 'bounceCharge', 'brokenPeriod', 'emiDay', 'firstEmi', 'foreclosureAfter', 'foreclosureCharge', 'foreclosureInterest', 'lateCharge',
      'rate', 'rateBasis', 'residualOn', 'roundingMode', 'tenureMax', 'tenureMin',
    ].sort());
  });

  it('a full state builds the engine’s EMI config (₹500 late charge after 3 days, 2% foreclosure, max ₹5,00,000); it round-trips', () => {
    const r = buildEmiConfig(full);
    expect(r.errors).toEqual({});
    expect(r.config).toEqual(emiSchemeConfigSchema.parse(TEST_EMI_SCHEME_CONFIG));
    expect(buildEmiConfig(emiStateFromConfig(r.config!)).config).toEqual(r.config);
  });

  it('final review P-M16: an out-of-range whole number is a coded error (worded by i18n with min/max), not English text', () => {
    const r = buildEmiConfig({ ...full, tenureMin: '0' });
    expect(r.errors.tenureMin).toEqual({ code: 'range', params: { min: 1, max: 360 } });
  });

  it('follow-up fields appear with their choice and are then required; the schema’s own rules reach the right field', () => {
    const fixed = { ...full, emiDay: 'FIXED_DAY_OF_MONTH' as const, firstEmi: 'NEXT_EMI_DAY_AFTER_MIN_GAP' as const };
    expect(emiVisibleFields(fixed)).toMatchObject({ emiDayOfMonth: true, firstEmiDays: true });
    expect(Object.keys(buildEmiConfig(fixed).errors).sort()).toEqual(['emiDayOfMonth', 'firstEmiDays']);
    // M-4: a fixed EMI day needs at least 31 days before the first EMI (refused at save, never at the counter).
    expect(buildEmiConfig({ ...fixed, emiDayOfMonth: '5', firstEmiDays: '15' }).errors.firstEmi).toMatchObject({ message: expect.stringContaining('31 days') });
    expect(buildEmiConfig({ ...full, allocation: ['FEES', 'FEES', 'PRINCIPAL'] }).errors.allocation).toEqual({ code: 'allocationOnce' });
    expect(buildEmiConfig({ ...full, tenureMin: '40' }).errors.tenureMonths ?? buildEmiConfig({ ...full, tenureMin: '40' }).errors.tenureMax).toBeDefined();
    expect(emiEditorFieldOf('lateCharge.paise')).toBe('lateAmount');
  });
});
