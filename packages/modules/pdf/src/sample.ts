// Owner: 3a track E. Clearly fake data for template previews (/admin/templates) and render tests. Never a real person.
import { schemeConfigV2Schema, type SchemeConfigV2 } from '@mmgc/domain';
import { tenureEndDate } from './terms';
import type { AgreementData, AppraisalSlipData, PdfJewelLine, ReceiptData } from './types';

/** A complete v2 scheme (every money rule chosen) — sample values only, not MMGC's rules. */
export const SAMPLE_TERMS: SchemeConfigV2 = schemeConfigV2Schema.parse({
  schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 300, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30',
  annualToDaily: null, minimumDays: 15, graceDays: 7, penalRateBps: 200, penalBasis: 'OVERDUE_INTEREST', penalStart: 'AFTER_INTEREST_DUE',
  penalFrom: 'GRACE_END', partMonthAsFull: null, partMonthCharge: null, partMonthAppliesOn: null, partMonthAfterByDays: null, monthCounting: 'CALENDAR_FROM_LOAN_DATE',
  interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, firstStubCycle: null, roundingMode: 'PAISA',
  roundingTieBreak: 'HALF_UP', roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'],
  loanPerGramPaise: { '916': '500000' }, maxLtvBps: 7500, tenure: { unit: 'MONTHS', count: 12 }, minAmountPaise: null, maxAmountPaise: null,
  emiMethod: null,
});

export const SAMPLE_JEWELS: PdfJewelLine[] = [
  { lineNo: 1, description: 'Sample chain', category: 'Chain', grossMg: 24_350, stoneMg: 0, netMg: 24_350, purityPpt: 916, testMethod: 'XRF', huid: 'AB12CD', thumbnail: null },
  { lineNo: 2, description: 'Sample bangle pair', category: 'Bangle', grossMg: 31_200, stoneMg: 1_150, netMg: 30_050, purityPpt: 916, testMethod: 'TOUCHSTONE', huid: null, thumbnail: null },
];

const LOAN_DATE = '2026-11-28';

/** The sample loan (₹2,70,000) stays within the sample eligible amount (₹2,72,000), as a real booking must. */
export function sampleAgreementData(): AgreementData {
  return {
    branchName: 'Sample branch',
    customer: { name: 'Sample Customer', cid: 'C000000', address: '1 Sample Street, Sample Town 600001' },
    loan: {
      subHead: 'SAMPLE-0001', loanDate: LOAN_DATE, principalPaise: 27_000_000n, schemeName: 'Sample gold scheme',
      interestRateText: '3% per month', tenureText: '12 months', tenureEndDate: tenureEndDate(LOAN_DATE, SAMPLE_TERMS), terms: SAMPLE_TERMS,
    },
    gold: { jewels: SAMPLE_JEWELS, totalNetMg: 54_400, metalValuePaise: 39_168_000n, goldRateDate: LOAN_DATE },
  };
}

export function sampleSlipData(): AppraisalSlipData {
  return {
    branchName: 'Sample branch', appraisalId: '00000000-0000-4000-8000-000000000001', requestRef: 'REQ000000', appraisedAt: new Date('2026-11-28T05:30:00Z'),
    appraiserName: 'Sample Appraiser', customer: { name: 'Sample Customer', cid: 'C000000' }, jewels: SAMPLE_JEWELS,
    totalNetMg: 54_400, metalValuePaise: 39_168_000n, goldRateDate: LOAN_DATE, eligiblePaise: 27_200_000n, ltvBps: 6944,
    schemeName: 'Sample gold scheme', loanSubHead: 'SAMPLE-0001',
  };
}

export function sampleReceiptData(): ReceiptData {
  return {
    branchName: 'Sample branch', payoutId: '00000000-0000-4000-8000-000000000002', receiptRef: 'REQ000000/1', paidAt: new Date('2026-11-28T08:45:00Z'),
    customer: { name: 'Sample Customer', cid: 'C000000' }, loanSubHead: 'SAMPLE-0001', amountPaise: 27_000_000n, mode: 'BANK',
    reference: 'UTR000000000001', preparedByName: 'Sample Accounts One', checkedByName: 'Sample Accounts Two',
  };
}
