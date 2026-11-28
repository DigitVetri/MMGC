import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { schemeTermsLines } from './terms';
import { mmgcLogoPng } from './layout';
import { pdfText } from './pdf-text.test-util';
import { renderAgreement, renderAppraisalSlip, renderReceipt, templateBlocks } from './render';
import { sampleAgreementData, sampleReceiptData, sampleSlipData, SAMPLE_TERMS } from './sample';
import type { RenderOptions, TemplateVersionRow } from './types';

const branding = {
  companyName: 'MMGC', companyLegalName: 'Max O Max Gold Consulting Pvt. Ltd.', companyAddress: 'Coimbatore, Tamil Nadu',
  companyPhone: '0422 000000', logoPng: mmgcLogoPng(),
};
const opts = (o: Partial<RenderOptions> = {}): RenderOptions => ({ language: 'en', draft: false, branding, ...o });

// The seeded DRAFT agreement v2 body (0017 migration), the wording an MD starts from.
const SEEDED_V2 = readFileSync(new URL('../../../db/drizzle/0017_stage3a_review_fixes.sql', import.meta.url), 'utf8');

const template = (body: string, isDraft = false, version = 3): TemplateVersionRow => ({
  id: '00000000-0000-4000-8000-0000000000aa', kind: 'LOAN_AGREEMENT', language: 'en', version, body, isDraft, note: null,
  createdByName: 'MD', createdAt: new Date('2026-11-28T00:00:00Z'),
});

const BODY = `## Gold loan agreement

{{companyLegalName}} ({{companyName}}), {{companyAddress}}, branch {{branchName}}, lends to {{customerName}} (customer {{customerCid}}), {{customerAddress}}.

## Loan

Loan {{loanNo}} dated {{loanDate}}: principal {{principal}} ({{principalInWords}}), scheme {{schemeName}} at {{interestRate}} for {{tenure}}, ending {{tenureEndDate}}.

## Rules

{{schemeTerms}}

## Gold

{{jewelTable}}

Total net weight {{totalNetWeight}} worth {{metalValue}} at the gold rate of {{goldRateDate}}.`;

describe('template blocks', () => {
  it('splits headings and paragraphs; single newlines stay inside a paragraph', () => {
    expect(templateBlocks('## Title\nfirst line\nsecond line\n\n\nPara {{loanNo}}\n\n  \n## Next')).toEqual([
      { kind: 'heading', text: 'Title' },
      { kind: 'paragraph', text: 'first line\nsecond line' },
      { kind: 'paragraph', text: 'Para {{loanNo}}' },
      { kind: 'heading', text: 'Next' },
    ]);
  });
});

describe('renderAgreement', () => {
  it('fills every placeholder and states every scheme rule (text snapshot)', async () => {
    const data = sampleAgreementData();
    const bytes = await renderAgreement(data, template(BODY), opts());
    const t = await pdfText(bytes);
    expect(t.flat).not.toContain('{{');
    expect(t.flat).not.toContain('DRAFT');
    for (const line of schemeTermsLines(SAMPLE_TERMS, { tenureEndDate: data.loan.tenureEndDate })) expect(t.flat).toContain(line);
    expect(t.flat).toContain('principal ₹2,81,000.00 (Rupees Two Lakh Eighty One Thousand Only)');
    expect(t.flat).toContain('ending 28 Nov 2027');
    expect(t.fonts.some((f) => f.includes('NotoSansTamil'))).toBe(true);
    expect(t.info.Title).toBe('Gold loan agreement');
    expect(t.pages.join('\n=== page ===\n')).toMatchSnapshot();
  });

  it('a DRAFT template prints the DRAFT watermark on every page; so does opts.draft', async () => {
    for (const [tpl, o] of [[template(BODY, true), opts()], [template(BODY, false), opts({ draft: true })]] as const) {
      const t = await pdfText(await renderAgreement(sampleAgreementData(), tpl, o));
      for (const page of t.pages) expect(page).toContain('DRAFT');
    }
  });

  it('renders the seeded DRAFT v2 wording', async () => {
    const m = /'LOAN_AGREEMENT', 'en', 2, true,\s*'[^']*(?:''[^']*)*',\s*([\s\S]*?)\);/.exec(SEEDED_V2);
    expect(m).not.toBeNull();
    // Re-assemble the SQL string literal concatenation into the body text.
    const body = [...m![1]!.matchAll(/E?'((?:[^']|'')*)'/g)].map((x) => x[1]!.replace(/''/g, "'").replace(/\\n/g, '\n')).join('');
    const t = await pdfText(await renderAgreement(sampleAgreementData(), template(body, true, 2), opts()));
    expect(t.flat).toContain('Sample Customer');
    expect(t.flat).toContain('Interest: 3% per month');
    expect(t.flat).not.toContain('{{');
  });

  it('Tamil text is embedded with the Tamil font and comes back out as Tamil', async () => {
    const data = sampleAgreementData();
    data.customer.name = 'முருகன் Sample';
    const t = await pdfText(await renderAgreement(data, template('## ஒப்பந்தம்\n\nகடன் பெறுபவர் {{customerName}}, கடன் எண் {{loanNo}}.\n\n{{schemeTerms}}'), opts({ language: 'ta' })));
    expect(t.flat).toMatch(/[஀-௿]/);
    expect(t.flat).toContain('SAMPLE-0001');
    expect(t.fonts.some((f) => f.includes('NotoSansTamil'))).toBe(true);
  });

  it('a long jewel list flows onto more pages with page numbers', async () => {
    const data = sampleAgreementData();
    data.gold.jewels = Array.from({ length: 60 }, (_, i) => ({ ...data.gold.jewels[0]!, lineNo: i + 1, description: `Sample ring ${i + 1}` }));
    const t = await pdfText(await renderAgreement(data, template(BODY), opts()));
    expect(t.pages.length).toBeGreaterThan(1);
    expect(t.pages.at(-1)).toContain(`Page ${t.pages.length} of ${t.pages.length}`);
    expect(t.flat).toContain('Sample ring 60');
  });

  it('the same data renders the same bytes (stable for data_sha256 audits)', async () => {
    const a = await renderAgreement(sampleAgreementData(), template(BODY), opts());
    const b = await renderAgreement(sampleAgreementData(), template(BODY), opts());
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});

describe('renderAppraisalSlip', () => {
  it('jewels table in grams (3 decimals), purity, test method, value, eligible amount and LTV (text snapshot)', async () => {
    const t = await pdfText(await renderAppraisalSlip(sampleSlipData(), opts()));
    for (const s of ['24.350 g', '1.150 g', '30.050 g', '54.400 g', '916', 'XRF', 'Touchstone', 'AB12CD', '₹3,91,680.00', '₹2,72,000.00', '69.44%', 'Sample gold scheme']) {
      expect(t.flat).toContain(s);
    }
    expect(t.pages.join('\n=== page ===\n')).toMatchSnapshot();
  });

  it('embeds PNG/JPEG thumbnails and notes photos it cannot print', async () => {
    const data = sampleSlipData();
    data.jewels = [
      { ...data.jewels[0]!, thumbnail: mmgcLogoPng() },
      { ...data.jewels[1]!, thumbnail: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]) },
    ];
    const bytes = await renderAppraisalSlip(data, opts());
    expect(Buffer.from(bytes).toString('latin1')).toContain('/Subtype /Image');
    expect((await pdfText(bytes)).flat).toContain('Photo on file');
  });
});

describe('renderReceipt', () => {
  it('amount in figures and Indian words, mode, reference and both staff (text snapshot)', async () => {
    const t = await pdfText(await renderReceipt(sampleReceiptData(), opts()));
    for (const s of ['₹2,81,000.00', 'Rupees Two Lakh Eighty One Thousand Only', 'Bank transfer', 'UTR000000000001', 'Sample Accounts One', 'Sample Accounts Two', 'SAMPLE-0001', '28 Nov 2026']) {
      expect(t.flat).toContain(s);
    }
    expect(t.flat).not.toContain('DRAFT');
    expect(t.pages.join('\n=== page ===\n')).toMatchSnapshot();
  });

  it('a cash payout has no reference', async () => {
    const t = await pdfText(await renderReceipt({ ...sampleReceiptData(), mode: 'CASH', reference: null, amountPaise: 1_999_950n }, opts()));
    expect(t.flat).toContain('Cash');
    expect(t.flat).toContain('Rupees Nineteen Thousand Nine Hundred Ninety Nine and Fifty Paise Only');
  });

  it('prints a text header when there is no logo', async () => {
    const t = await pdfText(await renderReceipt(sampleReceiptData(), opts({ branding: { ...branding, logoPng: null } })));
    expect(t.pages[0]!.split('\n')[0]).toMatch(/^MMGC /);
  });
});
