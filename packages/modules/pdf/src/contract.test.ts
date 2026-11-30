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
  it('track E renderers throw "not implemented: 3a-E"', async () => {
    await expect(renderAgreement({} as never, {} as never, opts)).rejects.toThrow(/not implemented: 3a-E/);
    await expect(renderAppraisalSlip({} as never, opts)).rejects.toThrow(/not implemented: 3a-E/);
    await expect(renderReceipt({} as never, opts)).rejects.toThrow(/not implemented: 3a-E/);
  });
});
