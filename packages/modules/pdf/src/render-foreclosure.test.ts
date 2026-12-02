// Track E: the foreclosure quote PDF (fixed layout) states every figure and how it is worked out.
import { describe, expect, it } from 'vitest';
import { pdfText } from './pdf-text.test-util';
import { previewForeclosureQuote, renderForeclosureQuote, type ForeclosureQuoteData } from './render-foreclosure';
import type { RenderOptions } from './types';

const branding = { companyName: 'MMGC', companyLegalName: 'MMGC Gold Finance', companyAddress: 'Coimbatore', companyPhone: '0422', logoPng: null };
const opts = (o: Partial<RenderOptions> = {}): RenderOptions => ({ language: 'en', draft: false, branding, ...o });
const data: ForeclosureQuoteData = {
  kind: 'FORECLOSURE_QUOTE', source: { type: 'loan_foreclosure_quote', id: '00000000-0000-4000-8000-000000000001' }, branchName: 'Head office',
  customer: { name: 'Kumar S', cid: 'CID0187' },
  loan: { subHead: 'BIKE-0001', loanTypeLabel: 'Bike loan', loanDate: '2026-01-15', principalPaise: 10_000_000n, schemeName: 'Bike 18%' },
  asOf: '2026-03-20', generatedAt: new Date('2026-03-20T10:00:00+05:30'), allowed: true, refusal: null,
  principalPaise: 9_211_512n, interestPaise: 176_266n, feesPaise: 50_000n, chargePaise: 184_230n, totalPaise: 9_622_008n,
  explain: ['Foreclosure charge 2% of ₹92,115.12 = ₹1,842.30'],
};

describe('renderForeclosureQuote', () => {
  it('prints the loan, the date it is valid on, each part, the total and the explanation', async () => {
    const t = await pdfText(await renderForeclosureQuote(data, null, opts()));
    for (const s of ['Foreclosure quote', 'BIKE-0001', 'Kumar S', '20 Mar 2026', '₹96,220.08', '₹92,115.12', '₹1,762.66', '₹1,842.30', '2% of ₹92,115.12']) {
      expect(t.flat).toContain(s);
    }
    expect(t.flat).not.toContain('DRAFT');
  });
  it('says how to pay (product owner, 3 Dec 2026): cash, UPI or bank transfer; no cheques', async () => {
    const t = await pdfText(await renderForeclosureQuote(data, null, opts()));
    expect(t.flat).toContain('Pay by cash, UPI or bank transfer.');
    expect(t.flat).toContain('Cheques are not accepted.');
  });
  it('a quote before the allowed EMIs says why; the preview is a DRAFT with sample data', async () => {
    const t = await pdfText(await renderForeclosureQuote({ ...data, allowed: false, refusal: 'This loan can be closed early after 3 EMI(s) are paid.' }, null, opts()));
    expect(t.flat).toContain('Not yet possible');
    const p = await pdfText(await previewForeclosureQuote({ id: 'x', kind: 'FORECLOSURE_QUOTE', language: 'en', version: 1, body: '', isDraft: true, note: null, createdByName: null, createdAt: new Date() }, opts()));
    expect(p.flat).toContain('DRAFT');
    expect(p.flat).toContain('Sample figures only');
  });
});
