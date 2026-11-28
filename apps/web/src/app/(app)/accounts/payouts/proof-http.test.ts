import { describe, expect, it } from 'vitest';
import { isMultipart, proofResponseHeaders, readCappedBody } from './proof-http';

const req = (chunks: number[], headers: Record<string, string> = {}) => {
  const body = new ReadableStream<Uint8Array>({
    start(c) { for (const n of chunks) c.enqueue(new Uint8Array(n)); c.close(); },
  });
  return new Request('http://localhost/x', { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
};

describe('proof upload / download HTTP helpers', () => {
  it('reads a body up to the cap and refuses one past it while streaming (no Content-Length needed)', async () => {
    expect((await readCappedBody(req([100, 200]), 300))?.byteLength).toBe(300);
    expect(await readCappedBody(req([100, 200, 1]), 300)).toBeNull();
  });
  it('accepts only multipart/form-data with a boundary', () => {
    expect(isMultipart('multipart/form-data; boundary=abc')).toBe(true);
    expect(isMultipart('application/json')).toBe(false);
    expect(isMultipart(null)).toBe(false);
  });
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
