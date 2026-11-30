import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { GET } = await import('./route');

describe('GET /api/aadhaar/zxing-reader.wasm', () => {
  it('serves the QR reader binary from our own origin, cacheable', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/wasm');
    expect(res.headers.get('cache-control')).toMatch(/max-age=\d+/);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.subarray(0, 4)]).toEqual([0x00, 0x61, 0x73, 0x6d]); // "\0asm"
  });
});
