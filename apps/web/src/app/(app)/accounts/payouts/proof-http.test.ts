import { describe, expect, it } from 'vitest';
import { proofResponseHeaders } from './proof-http';

describe('proof download headers', () => {
  it('download headers: PDFs as attachment unless inline is asked; images inline; same-origin, no sniffing, locked-down CSP; safe name', () => {
    const pdf = proofResponseHeaders('application/pdf', 'Bank "slip"\r\n.pdf', false);
    expect(pdf['content-disposition']).toBe('attachment; filename="Bank_slip_.pdf"');
    expect(proofResponseHeaders('application/pdf', 'a.pdf', true)['content-disposition']).toMatch(/^inline;/);
    const img = proofResponseHeaders('image/png', 'utr.png', false);
    expect(img['content-disposition']).toMatch(/^inline;/);
    expect(img).toMatchObject({
      'cross-origin-resource-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
    });
    expect(img['content-security-policy']).toContain("default-src 'none'");
  });
});
