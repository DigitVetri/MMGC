// Owner: 3a track F. An imported loan's "From the imported sheet" section: what the import stored, as label + value entries.
// Pure. Only known keys are shown, in a fixed order; money stays paise as a decimal string (formatted by the page).
import type { ImportedSheet } from '@mmgc/lending';

export const IMPORTED_SHEET_KEYS = [
  'source', 'subHeadAsWritten', 'pendingPrincipal', 'pendingInterest', 'asOf', 'interestOrEmi', 'closing', 'dueNow', 'ltv', 'roi',
  'monthsDue', 'lastPaidDate', 'lastPaidAmount', 'remarks', 'followByAsWritten', 'supportAsWritten',
] as const;
export type ImportedSheetKey = (typeof IMPORTED_SHEET_KEYS)[number];

export type ImportedSheetEntry =
  | { key: 'source'; sheet: string; row: number }
  | { key: 'pendingPrincipal' | 'pendingInterest' | 'interestOrEmi' | 'closing' | 'dueNow' | 'lastPaidAmount'; paise: string }
  | { key: 'roi'; bps: number }
  | { key: 'subHeadAsWritten' | 'asOf' | 'ltv' | 'monthsDue' | 'lastPaidDate' | 'remarks' | 'followByAsWritten' | 'supportAsWritten'; text: string };

/** Money the importer wrote into legacy_terms (paise strings). */
const TERM_MONEY = { interestOrEmi: 'interestOrEmiPaise', closing: 'closingPaise', dueNow: 'dueNowPaise' } as const;
const TERM_TEXT = ['subHeadAsWritten', 'ltv', 'remarks', 'followByAsWritten', 'supportAsWritten'] as const;
const MAX_TEXT = 200;

export function importedSheetEntries(sheet: ImportedSheet, roiBpsPerMonth: number | null): ImportedSheetEntry[] {
  const terms = sheet.terms ?? {};
  const o = sheet.opening;
  const byKey = new Map<ImportedSheetKey, ImportedSheetEntry>();
  if (typeof terms.sheet === 'string' && Number.isInteger(terms.row)) byKey.set('source', { key: 'source', sheet: terms.sheet, row: terms.row as number });
  for (const k of TERM_TEXT) {
    const v = terms[k];
    if (typeof v === 'string' && v.trim() !== '') byKey.set(k, { key: k, text: v.trim().slice(0, MAX_TEXT) });
  }
  for (const [k, field] of Object.entries(TERM_MONEY) as [keyof typeof TERM_MONEY, string][]) {
    const v = terms[field];
    if (typeof v === 'string' && /^-?\d{1,18}$/.test(v)) byKey.set(k, { key: k, paise: v });
  }
  if (o) {
    byKey.set('pendingPrincipal', { key: 'pendingPrincipal', paise: o.principalPaise.toString() });
    byKey.set('pendingInterest', { key: 'pendingInterest', paise: o.interestPaise.toString() });
    if (o.asOf) byKey.set('asOf', { key: 'asOf', text: o.asOf });
    if (o.monthsDue !== null) byKey.set('monthsDue', { key: 'monthsDue', text: String(o.monthsDue) });
    if (o.lastPaidDate) byKey.set('lastPaidDate', { key: 'lastPaidDate', text: o.lastPaidDate });
    if (o.lastPaidPaise !== null) byKey.set('lastPaidAmount', { key: 'lastPaidAmount', paise: o.lastPaidPaise.toString() });
  }
  if (roiBpsPerMonth !== null) byKey.set('roi', { key: 'roi', bps: roiBpsPerMonth });
  return IMPORTED_SHEET_KEYS.flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []));
}
