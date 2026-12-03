import { describe, expect, it } from 'vitest';
import { canonicalJson, generatedDocumentS3Key, renderAgreement, renderAppraisalSlip, renderDataSha256, renderReceipt, type RenderOptions } from './index';

const opts: RenderOptions = {
  language: 'en', draft: true,
  branding: { companyName: 'MMGC', companyLegalName: 'MMGC Ltd', companyAddress: 'Coimbatore', companyPhone: '', logoPng: null },
};

describe('pdf contract', () => {
  it('canonical JSON sorts keys and writes bigint/Date/bytes stably', () => {
    expect(canonicalJson({ b: 1n, a: [new Date('2026-11-28T00:00:00Z')] })).toBe('{"a":["2026-11-28T00:00:00.000Z"],"b":"1"}');
    expect(renderDataSha256({ x: 1, y: 2 })).toBe(renderDataSha256({ y: 2, x: 1 }));
    expect(renderDataSha256({ x: 1 })).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalJson({ p: new Uint8Array([1]) })).toMatch(/^\{"p":"sha256:[0-9a-f]{64}"\}$/);
  });
  it('generated PDFs live under the vault prefix', () => {
    expect(generatedDocumentS3Key('c1', 'd1')).toBe('vault/customers/c1/generated/d1.pdf');
  });
  it('track E renderers return PDF bytes', async () => {
    const { sampleAgreementData, sampleReceiptData, sampleSlipData } = await import('./sample');
    const pdf = (b: Uint8Array) => Buffer.from(b.slice(0, 5)).toString('latin1');
    const body = '## Agreement\n\n{{customerName}} {{loanNo}} {{principal}}\n\n{{schemeTerms}}\n\n{{jewelTable}}';
    const template = { id: 'x', kind: 'LOAN_AGREEMENT', language: 'en', version: 1, body, isDraft: true, note: null, createdByName: null, createdAt: new Date(0) } as const;
    expect(pdf(await renderAgreement(sampleAgreementData(), template, opts))).toBe('%PDF-');
    expect(pdf(await renderAppraisalSlip(sampleSlipData(), opts))).toBe('%PDF-');
    expect(pdf(await renderReceipt(sampleReceiptData(), opts))).toBe('%PDF-');
  });
});
