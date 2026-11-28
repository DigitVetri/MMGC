// What an imported loan's row said on the old sheet (loans.legacy_terms from the importer), for the loan's details.
// Only known keys are shown; money is paise as a decimal string.

export const LEGACY_TERM_KEYS = [
  'title', 'where', 'source', 'subHeadAsWritten', 'interestOrEmiPaise', 'closingPaise', 'dueNowPaise', 'ltv', 'remarks', 'followByAsWritten', 'supportAsWritten',
] as const;

export type LegacyTermEntry =
  | { key: 'source'; sheet: string; row: number }
  | { key: 'interestOrEmiPaise' | 'closingPaise' | 'dueNowPaise'; paise: string }
  | { key: 'subHeadAsWritten' | 'ltv' | 'remarks' | 'followByAsWritten' | 'supportAsWritten'; text: string };

const MONEY = ['interestOrEmiPaise', 'closingPaise', 'dueNowPaise'] as const;
const TEXT = ['subHeadAsWritten', 'ltv', 'remarks', 'followByAsWritten', 'supportAsWritten'] as const;

export function legacyTermEntries(terms: Record<string, unknown> | null | undefined): LegacyTermEntry[] {
  if (!terms) return [];
  const out: LegacyTermEntry[] = [];
  if (typeof terms.sheet === 'string' && typeof terms.row === 'number') out.push({ key: 'source', sheet: terms.sheet, row: terms.row });
  const text = (k: (typeof TEXT)[number]) => {
    const v = terms[k];
    if (typeof v === 'string' && v.trim() !== '') out.push({ key: k, text: v.slice(0, 200) });
  };
  text('subHeadAsWritten');
  for (const k of MONEY) {
    const v = terms[k];
    if (typeof v === 'string' && /^-?\d{1,18}$/.test(v)) out.push({ key: k, paise: v });
  }
  for (const k of TEXT.slice(1)) text(k);
  return out;
}
