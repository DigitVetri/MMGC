import { describe, expect, it } from 'vitest';
import { messages } from '@/i18n/messages';
import { LEGACY_TERM_KEYS, legacyTermEntries } from './legacy-terms';

describe('legacy terms of an imported loan (loans.legacy_terms, written by the importer)', () => {
  it('lists what the old sheet said, money as paise, in a fixed order; empty and unknown parts are left out', () => {
    expect(legacyTermEntries({
      sheet: 'MASTER', row: 12, subHeadAsWritten: 'grc  5970 / TN38', interestOrEmiPaise: '150050', closingPaise: null, dueNowPaise: '120000',
      ltv: '72%', remarks: '', followByAsWritten: 'DHEEPAK', supportAsWritten: null, injected: '<script>',
    })).toEqual([
      { key: 'source', sheet: 'MASTER', row: 12 },
      { key: 'subHeadAsWritten', text: 'grc  5970 / TN38' },
      { key: 'interestOrEmiPaise', paise: '150050' },
      { key: 'dueNowPaise', paise: '120000' },
      { key: 'ltv', text: '72%' },
      { key: 'followByAsWritten', text: 'DHEEPAK' },
    ]);
    expect(legacyTermEntries(null)).toEqual([]);
    expect(legacyTermEntries({ interestOrEmiPaise: '12x' })).toEqual([]);
    for (const k of LEGACY_TERM_KEYS) expect(messages.customer360.loans.legacy, k).toHaveProperty(k);
  });
});
