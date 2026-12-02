// Owner: 3b track D. The purchase.deductions editor's model (pure): the four deduction lines of answer 1.7, each a % of the
// value or a fixed amount, typed by an MD. Nothing is preselected for an unset line; "no deductions" must be chosen on
// purpose and saves every line as 0 % (the schema keeps all four lines, so "no deduction" is a 0 line, never a gap).
import {
  PURCHASE_DEDUCTION_CODES, parsePercentToBps, parseRupees, purchaseDeductionsSettingSchema, type PurchaseDeductionCode, type PurchaseDeductionsSetting,
} from '@mmgc/domain';

export type DeductionKindChoice = 'PERCENT_OF_VALUE' | 'FIXED';
export interface DeductionLineForm { kind: DeductionKindChoice | null; text: string }

/** What the form shows for a stored value (null = never set: no kind chosen, empty boxes). */
export function deductionsToForm(value: PurchaseDeductionsSetting | null): Record<PurchaseDeductionCode, DeductionLineForm> {
  const out = {} as Record<PurchaseDeductionCode, DeductionLineForm>;
  for (const code of PURCHASE_DEDUCTION_CODES) {
    const v = value?.[code];
    if (!v) out[code] = { kind: null, text: '' };
    else if (v.kind === 'PERCENT_OF_VALUE') out[code] = { kind: v.kind, text: bpsText(v.bps) };
    else out[code] = { kind: v.kind, text: rupeesText(BigInt(v.paise)) };
  }
  return out;
}

export type DeductionsFormError = { code: PurchaseDeductionCode; problem: 'choose' | 'badPercent' | 'badAmount' };

/**
 * Reads the editor: `kind:<CODE>` (PERCENT_OF_VALUE | FIXED) and `value:<CODE>` (percent like "2.5" or rupees like
 * "1,500.50") for each line; `noDeductions` = "on" saves every line as 0 % without reading the lines.
 */
export function deductionsFromForm(get: (name: string) => string | null): { ok: true; value: PurchaseDeductionsSetting } | { ok: false; error: DeductionsFormError } {
  if (get('noDeductions') === 'on') {
    const zero = Object.fromEntries(PURCHASE_DEDUCTION_CODES.map((c) => [c, { kind: 'PERCENT_OF_VALUE', bps: 0 }]));
    return { ok: true, value: purchaseDeductionsSettingSchema.parse(zero) };
  }
  const value: Record<string, unknown> = {};
  for (const code of PURCHASE_DEDUCTION_CODES) {
    const kind = get(`kind:${code}`);
    const text = (get(`value:${code}`) ?? '').trim();
    if (kind === 'PERCENT_OF_VALUE') {
      let bps: number;
      try { bps = parsePercentToBps(text); } catch { return { ok: false, error: { code, problem: 'badPercent' } }; }
      if (bps > 10_000) return { ok: false, error: { code, problem: 'badPercent' } };
      value[code] = { kind, bps };
    } else if (kind === 'FIXED') {
      let paise: bigint;
      try { paise = parseRupees(text); } catch { return { ok: false, error: { code, problem: 'badAmount' } }; }
      if (paise < 0n) return { ok: false, error: { code, problem: 'badAmount' } };
      value[code] = { kind, paise: paise.toString() };
    } else return { ok: false, error: { code, problem: 'choose' } };
  }
  return { ok: true, value: purchaseDeductionsSettingSchema.parse(value) };
}

function bpsText(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}`;
}

function rupeesText(paise: bigint): string {
  const r = paise / 100n;
  const p = paise % 100n;
  return p === 0n ? r.toString() : `${r}.${p.toString().padStart(2, '0')}`;
}
