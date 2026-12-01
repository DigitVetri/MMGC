import { describe, expect, it } from 'vitest';
import { messages } from '@/i18n/messages';
import { IMPORTED_SHEET_KEYS, importedSheetEntries } from './imported-sheet';

const opening = {
  principalPaise: 8_000_000n, interestPaise: 120_050n, penalPaise: 0n, totalPaise: 8_120_050n, asOf: '2026-11-01',
  monthsDue: 2, lastPaidDate: '2026-09-15', lastPaidPaise: 150_000n,
};

describe('an imported loan\'s "From the imported sheet" section', () => {
  it('lists what the import stored in a fixed order; empty, malformed and unknown parts are left out', () => {
    expect(importedSheetEntries({
      terms: {
        sheet: 'MASTER', row: 12, subHeadAsWritten: 'grc  5970 / TN38', interestOrEmiPaise: '150050', closingPaise: null, dueNowPaise: '12x',
        ltv: '72%', remarks: '  ', followByAsWritten: 'DHEEPAK', supportAsWritten: null, injected: '<script>',
      },
      opening,
    }, 200)).toEqual([
      { key: 'source', sheet: 'MASTER', row: 12 },
      { key: 'subHeadAsWritten', text: 'grc  5970 / TN38' },
      { key: 'pendingPrincipal', paise: '8000000' },
      { key: 'pendingInterest', paise: '120050' },
      { key: 'asOf', text: '2026-11-01' },
      { key: 'interestOrEmi', paise: '150050' },
      { key: 'ltv', text: '72%' },
      { key: 'roi', bps: 200 },
      { key: 'monthsDue', text: '2' },
      { key: 'lastPaidDate', text: '2026-09-15' },
      { key: 'lastPaidAmount', paise: '150000' },
      { key: 'followByAsWritten', text: 'DHEEPAK' },
    ]);
  });
  it('shows only the opening figures when no sheet terms were stored, and nothing made up when neither was', () => {
    expect(importedSheetEntries({ terms: null, opening: { ...opening, monthsDue: null, lastPaidDate: null, lastPaidPaise: null } }, null).map((e) => e.key))
      .toEqual(['pendingPrincipal', 'pendingInterest', 'asOf']);
    expect(importedSheetEntries({ terms: null, opening: null }, null)).toEqual([]);
  });
  it('has an English label for every entry', () => {
    for (const k of IMPORTED_SHEET_KEYS) expect(messages.goldLoan.loan.importedSheet.labels, k).toHaveProperty(k);
  });
});
