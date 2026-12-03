import { describe, expect, it } from 'vitest';
import { policyConditionsSchema } from '@mmgc/domain';
import { EMPTY_FIELDS, conditionsFromFields, fieldsFromConditions } from './policy-form-model';

describe('policy editor fields ⇄ conditions', () => {
  it('a top-up policy as the proposal\'s example (6 months, 70 %, ₹50,000) — test values typed by the MD', () => {
    const r = conditionsFromFields('TOP_UP', { ...EMPTY_FIELDS, months: '6', ltvPercent: '70', amountRupees: '50,000' });
    expect(r).toEqual({ ok: true, conditions: { type: 'TOP_UP', requireKycVerified: true, noOverdueMonths: 6, maxLtvAfterBps: 7000, maxAmountPaise: '5000000' } });
    if (r.ok) expect(policyConditionsSchema.parse(r.conditions)).toEqual(r.conditions);
  });
  it('every field is required — nothing is filled in (no defaults)', () => {
    expect(conditionsFromFields('TOP_UP', EMPTY_FIELDS)).toEqual({ ok: false, fieldErrors: { months: 'required', ltvPercent: 'required', amountRupees: 'required' } });
    expect(conditionsFromFields('RENEWAL', EMPTY_FIELDS)).toEqual({ ok: false, fieldErrors: { months: 'required', ltvPercent: 'required' } });
    expect(conditionsFromFields('REPEAT_CUSTOMER_GOLD_LOAN', EMPTY_FIELDS))
      .toEqual({ ok: false, fieldErrors: { minClosedLoans: 'required', amountRupees: 'required', ltvPercent: 'required' } });
  });
  it('text that is not a number is refused with the field to fix', () => {
    expect(conditionsFromFields('RENEWAL', { ...EMPTY_FIELDS, months: '6.5', ltvPercent: 'seventy' }))
      .toEqual({ ok: false, fieldErrors: { months: 'wholeNumber', ltvPercent: 'percent' } });
    expect(conditionsFromFields('REPEAT_CUSTOMER_GOLD_LOAN', { ...EMPTY_FIELDS, minClosedLoans: '2', ltvPercent: '75', amountRupees: '-5' }))
      .toEqual({ ok: false, fieldErrors: { amountRupees: 'rupees' } });
  });
  it('a saved version comes back as the same fields (62.5 %, ₹49,999.50)', () => {
    const c = { type: 'REPEAT_CUSTOMER_GOLD_LOAN', minClosedLoans: 3, maxAmountPaise: '4999950', maxLtvBps: 6250 } as const;
    const f = fieldsFromConditions(c);
    expect(f).toEqual({ ...EMPTY_FIELDS, minClosedLoans: '3', amountRupees: '49999.50', ltvPercent: '62.5' });
    expect(conditionsFromFields('REPEAT_CUSTOMER_GOLD_LOAN', f)).toEqual({ ok: true, conditions: c });
  });
});
