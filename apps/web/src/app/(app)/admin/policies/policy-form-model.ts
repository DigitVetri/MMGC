// Owner: 3b track F. The policy editor's fields ⇄ the policy conditions (pure; the service validates again). Every
// number is typed by an MD: an empty field is an error, never a default (MMGC starts with no policies, PDF §12.2).
import { MoneyParseError, PercentParseError, formatBps, parsePercentToBps, parseRupees, type PolicyConditions } from '@mmgc/domain';

export type EditablePolicyType = 'TOP_UP' | 'RENEWAL' | 'REPEAT_CUSTOMER_GOLD_LOAN';

/** What the form posts (as typed). */
export interface PolicyFormFields {
  months: string;
  ltvPercent: string;
  amountRupees: string;
  minClosedLoans: string;
}

export const EMPTY_FIELDS: PolicyFormFields = { months: '', ltvPercent: '', amountRupees: '', minClosedLoans: '' };

/** Which fields each kind of policy asks for. */
export const FIELDS_BY_TYPE: Record<EditablePolicyType, (keyof PolicyFormFields)[]> = {
  TOP_UP: ['months', 'ltvPercent', 'amountRupees'],
  RENEWAL: ['months', 'ltvPercent'],
  REPEAT_CUSTOMER_GOLD_LOAN: ['minClosedLoans', 'amountRupees', 'ltvPercent'],
};

/** The messages a field error can carry (keys of policies.editor). */
export type FieldErrorKey = 'required' | 'wholeNumber' | 'percent' | 'rupees';

export type ConditionsResult =
  | { ok: true; conditions: PolicyConditions }
  | { ok: false; fieldErrors: Partial<Record<keyof PolicyFormFields, FieldErrorKey>> };

const WHOLE = /^\d{1,4}$/;

/**
 * Builds the conditions from what the MD typed. Range checks (1–120 months, 0–100 %, more than ₹0) are the domain
 * schema's (the service reports them); this only turns text into numbers.
 */
export function conditionsFromFields(type: EditablePolicyType, f: PolicyFormFields): ConditionsResult {
  const errors: Partial<Record<keyof PolicyFormFields, FieldErrorKey>> = {};
  const need = FIELDS_BY_TYPE[type];
  const text = (k: keyof PolicyFormFields) => f[k].trim();
  for (const k of need) if (text(k) === '') errors[k] = 'required';
  const whole = (k: 'months' | 'minClosedLoans') => {
    if (errors[k]) return 0;
    if (!WHOLE.test(text(k))) { errors[k] = 'wholeNumber'; return 0; }
    return Number(text(k));
  };
  const bps = () => {
    if (errors.ltvPercent) return 0;
    try { return parsePercentToBps(text('ltvPercent')); } catch (e) {
      if (!(e instanceof PercentParseError)) throw e;
      errors.ltvPercent = 'percent';
      return 0;
    }
  };
  const paise = () => {
    if (errors.amountRupees) return '0';
    try {
      const p = parseRupees(text('amountRupees'));
      if (p < 0n) { errors.amountRupees = 'rupees'; return '0'; }
      return p.toString();
    } catch (e) {
      if (!(e instanceof MoneyParseError)) throw e;
      errors.amountRupees = 'rupees';
      return '0';
    }
  };
  let conditions: PolicyConditions;
  switch (type) {
    case 'TOP_UP':
      conditions = { type, requireKycVerified: true, noOverdueMonths: whole('months'), maxLtvAfterBps: bps(), maxAmountPaise: paise() };
      break;
    case 'RENEWAL':
      conditions = { type, cleanHistoryMonths: whole('months'), maxLtvBps: bps() };
      break;
    case 'REPEAT_CUSTOMER_GOLD_LOAN':
      conditions = { type, minClosedLoans: whole('minClosedLoans'), maxAmountPaise: paise(), maxLtvBps: bps() };
      break;
  }
  return Object.keys(errors).length ? { ok: false, fieldErrors: errors } : { ok: true, conditions };
}

const rupees = (paise: string) => {
  const p = BigInt(paise);
  return p % 100n === 0n ? (p / 100n).toString() : `${p / 100n}.${(p % 100n).toString().padStart(2, '0')}`;
};

/** The fields showing a saved version (to change it). */
export function fieldsFromConditions(c: PolicyConditions): PolicyFormFields {
  switch (c.type) {
    case 'TOP_UP':
      return { months: String(c.noOverdueMonths), ltvPercent: formatBps(c.maxLtvAfterBps).replace('%', ''), amountRupees: rupees(c.maxAmountPaise), minClosedLoans: '' };
    case 'RENEWAL':
      return { ...EMPTY_FIELDS, months: String(c.cleanHistoryMonths), ltvPercent: formatBps(c.maxLtvBps).replace('%', '') };
    case 'REPEAT_CUSTOMER_GOLD_LOAN':
      return { ...EMPTY_FIELDS, minClosedLoans: String(c.minClosedLoans), ltvPercent: formatBps(c.maxLtvBps).replace('%', ''), amountRupees: rupees(c.maxAmountPaise) };
    case 'INTEREST_UPI_POSTING':
      return EMPTY_FIELDS;
  }
}

/** The service's field paths (policyConditionsSchema) → the form's fields. */
export const SERVICE_FIELD: Record<string, keyof PolicyFormFields> = {
  noOverdueMonths: 'months', cleanHistoryMonths: 'months', maxLtvAfterBps: 'ltvPercent', maxLtvBps: 'ltvPercent', maxAmountPaise: 'amountRupees',
  minClosedLoans: 'minClosedLoans',
};
