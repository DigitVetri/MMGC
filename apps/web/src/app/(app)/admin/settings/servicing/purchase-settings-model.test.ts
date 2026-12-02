// Track D — the purchase.deductions editor's model. Worked examples (sample numbers, not MMGC's rules).
import { describe, expect, it } from 'vitest';
import { deductionsFromForm, deductionsToForm } from './purchase-settings-model';

const form = (entries: Record<string, string>) => (name: string) => entries[name] ?? null;

describe('purchase.deductions editor', () => {
  it('reads each line as a % of the value or a fixed amount (2.5 % → 250 bps; ₹1,500.50 → 150050 paise)', () => {
    const r = deductionsFromForm(form({
      'kind:STONE_WEIGHT': 'PERCENT_OF_VALUE', 'value:STONE_WEIGHT': '2.5',
      'kind:PURITY_ADJUSTMENT': 'PERCENT_OF_VALUE', 'value:PURITY_ADJUSTMENT': '0',
      'kind:MELTING_LOSS': 'PERCENT_OF_VALUE', 'value:MELTING_LOSS': '1.25 %',
      'kind:TESTING_CHARGE': 'FIXED', 'value:TESTING_CHARGE': '₹1,500.50',
    }));
    expect(r).toEqual({
      ok: true,
      value: {
        STONE_WEIGHT: { kind: 'PERCENT_OF_VALUE', bps: 250 },
        PURITY_ADJUSTMENT: { kind: 'PERCENT_OF_VALUE', bps: 0 },
        MELTING_LOSS: { kind: 'PERCENT_OF_VALUE', bps: 125 },
        TESTING_CHARGE: { kind: 'FIXED', paise: '150050' },
      },
    });
  });

  it('"no deductions" must be chosen on purpose and saves every line as 0 %', () => {
    const r = deductionsFromForm(form({ noDeductions: 'on' }));
    expect(r.ok && Object.values(r.value)).toEqual([0, 0, 0, 0].map((bps) => ({ kind: 'PERCENT_OF_VALUE', bps })));
  });

  it('nothing is assumed: a line without a choice, a bad percent or a bad amount is refused and named', () => {
    expect(deductionsFromForm(form({}))).toEqual({ ok: false, error: { code: 'STONE_WEIGHT', problem: 'choose' } });
    const three = {
      'kind:STONE_WEIGHT': 'FIXED', 'value:STONE_WEIGHT': '0',
      'kind:PURITY_ADJUSTMENT': 'PERCENT_OF_VALUE', 'value:PURITY_ADJUSTMENT': '1',
      'kind:MELTING_LOSS': 'PERCENT_OF_VALUE', 'value:MELTING_LOSS': '1',
    };
    expect(deductionsFromForm(form(three))).toEqual({ ok: false, error: { code: 'TESTING_CHARGE', problem: 'choose' } });
    expect(deductionsFromForm(form({ ...three, 'kind:TESTING_CHARGE': 'PERCENT_OF_VALUE', 'value:TESTING_CHARGE': '100.01' })))
      .toEqual({ ok: false, error: { code: 'TESTING_CHARGE', problem: 'badPercent' } });
    expect(deductionsFromForm(form({ ...three, 'kind:TESTING_CHARGE': 'PERCENT_OF_VALUE', 'value:TESTING_CHARGE': '1.234' })))
      .toEqual({ ok: false, error: { code: 'TESTING_CHARGE', problem: 'badPercent' } });
    expect(deductionsFromForm(form({ ...three, 'kind:TESTING_CHARGE': 'FIXED', 'value:TESTING_CHARGE': '-5' })))
      .toEqual({ ok: false, error: { code: 'TESTING_CHARGE', problem: 'badAmount' } });
    expect(deductionsFromForm(form({ ...three, 'kind:TESTING_CHARGE': 'FIXED', 'value:TESTING_CHARGE': '' })))
      .toEqual({ ok: false, error: { code: 'TESTING_CHARGE', problem: 'badAmount' } });
  });

  it('shows a stored value back (round trip); never set → no kind chosen, empty boxes', () => {
    expect(deductionsToForm(null).STONE_WEIGHT).toEqual({ kind: null, text: '' });
    const stored = {
      STONE_WEIGHT: { kind: 'PERCENT_OF_VALUE' as const, bps: 250 },
      PURITY_ADJUSTMENT: { kind: 'PERCENT_OF_VALUE' as const, bps: 5 },
      MELTING_LOSS: { kind: 'FIXED' as const, paise: '150050' },
      TESTING_CHARGE: { kind: 'FIXED' as const, paise: '20000' },
    };
    const shown = deductionsToForm(stored);
    expect(shown).toEqual({
      STONE_WEIGHT: { kind: 'PERCENT_OF_VALUE', text: '2.5' },
      PURITY_ADJUSTMENT: { kind: 'PERCENT_OF_VALUE', text: '0.05' },
      MELTING_LOSS: { kind: 'FIXED', text: '1500.50' },
      TESTING_CHARGE: { kind: 'FIXED', text: '200' },
    });
    const back = Object.fromEntries(Object.entries(shown).flatMap(([c, l]) => [[`kind:${c}`, l.kind!], [`value:${c}`, l.text]]));
    expect(deductionsFromForm(form(back))).toEqual({ ok: true, value: stored });
  });
});
