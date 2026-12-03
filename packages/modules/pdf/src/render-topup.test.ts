// Track B: the top-up addendum — the MD's wording filled from the top-up, the figures always printed, DRAFT on previews.
import { describe, expect, it } from 'vitest';
import { mmgcLogoPng } from './layout';
import { pdfText } from './pdf-text.test-util';
import { NO_FINAL_TOPUP_ADDENDUM_MESSAGE, previewTopUpAddendum, renderTopUpAddendum, sampleTopUpAddendumData, topUpAddendumValues } from './render-topup';
import type { RenderOptions, TemplateVersionRow } from './types';

const branding = { companyName: 'MMGC', companyLegalName: 'Max O Max Gold Consulting Pvt. Ltd.', companyAddress: 'Coimbatore', companyPhone: '0', logoPng: mmgcLogoPng() };
const opts: RenderOptions = { language: 'en', draft: false, branding };
const template = (body: string, isDraft = false): TemplateVersionRow => ({
  id: '00000000-0000-4000-8000-0000000000ab', kind: 'TOPUP_ADDENDUM', language: 'en', version: 2, body, isDraft, note: null, createdByName: 'MD',
  createdAt: new Date('2026-12-01T00:00:00Z'),
});
const BODY = '## Top-up addendum\n\nLoan {{loanNo}} of {{customerName}} is topped up by {{topUpAmount}} ({{topUpAmountInWords}}) on {{topUpDate}}; {{interestDeducted}} interest due is taken from it. Principal {{principalBefore}} becomes {{principalAfter}}.\n\n{{schemeTerms}}';

describe('renderTopUpAddendum', () => {
  it('fills the wording and prints every figure (₹20,000 − ₹8,100 interest = ₹11,900 paid)', async () => {
    const data = sampleTopUpAddendumData();
    const v = topUpAddendumValues(data, opts);
    expect(v.topUpAmount).toBe('₹20,000.00');
    expect(v.interestDeducted).toBe('₹8,100.00');
    // M2 m-B5: penal and the net paid have their own placeholders (interestDeducted is the interest alone).
    expect(topUpAddendumValues({ ...data, penalDeductedPaise: 50_000n, netPayoutPaise: 1_140_000n }, opts))
      .toMatchObject({ interestDeducted: '₹8,100.00', penalDeducted: '₹500.00', netPayout: '₹11,400.00' });
    expect(v.principalAfter).toBe('₹2,90,000.00');
    const t = await pdfText(await renderTopUpAddendum(data, template(BODY), opts));
    expect(t.flat).toContain('Loan SAMPLE-0001 of Sample Customer is topped up by ₹20,000.00');
    expect(t.flat).toContain('Paid to the customer');
    expect(t.flat).toContain('₹11,900.00');
    expect(t.flat).toContain('The loan keeps its maturity date.');
    expect(t.flat).not.toContain('{{');
  });

  it('refuses without a template (no FINAL addendum, decision Q4 pattern)', async () => {
    await expect(renderTopUpAddendum(sampleTopUpAddendumData(), null, opts)).rejects.toThrow(NO_FINAL_TOPUP_ADDENDUM_MESSAGE);
  });

  it('a preview is always marked DRAFT', async () => {
    const t = await pdfText(await previewTopUpAddendum(template(BODY), opts));
    expect(t.flat).toContain('DRAFT');
  });
});
