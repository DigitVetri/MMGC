import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMultipart, isSameOrigin, readCappedBody, readCappedText } from './route-guards';

function chunked(chunks: number, size: number): { stream: ReadableStream<Uint8Array>; pulled: () => number; cancelled: () => boolean } {
  let n = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (n >= chunks) return c.close();
      n++;
      c.enqueue(new Uint8Array(size).fill(65));
    },
    cancel() { cancelled = true; },
  });
  return { stream, pulled: () => n, cancelled: () => cancelled };
}

afterEach(() => vi.unstubAllEnvs());

describe('readCappedBody / readCappedText (one capped reader for every upload and report route)', () => {
  it('reads a chunked body (no Content-Length) under the cap', async () => {
    expect((await readCappedBody(chunked(4, 1000).stream, 5000))!.byteLength).toBe(4000);
    expect(await readCappedText(chunked(2, 3).stream, 10)).toBe('AAAAAA');
    expect((await readCappedBody(null, 10))!.byteLength).toBe(0);
  });
  it('stops reading and cancels the stream as soon as the cap is passed', async () => {
    const big = chunked(1000, 1000);
    expect(await readCappedBody(big.stream, 5000)).toBeNull();
    expect(big.pulled()).toBeLessThan(10);
    expect(big.cancelled()).toBe(true);
    expect(await readCappedText(chunked(3, 50).stream, 100)).toBeNull();
  });
  it('requires multipart/form-data where a route takes uploads', () => {
    expect(isMultipart('multipart/form-data; boundary=----x')).toBe(true);
    expect(isMultipart('application/octet-stream')).toBe(false);
    expect(isMultipart(null)).toBe(false);
  });
});

describe('isSameOrigin (one rule, as Next applies to server actions)', () => {
  const req = (origin: string | null, headers: Record<string, string> = {}) => new Request('http://localhost:3200/api/x', {
    method: 'POST', headers: { ...(origin ? { origin } : {}), ...headers },
  });
  it('the Origin must be this app: the request host (or the proxy-forwarded host) or APP_ORIGIN', () => {
    expect(isSameOrigin(req('http://localhost:3200', { host: 'localhost:3200' }))).toBe(true);
    expect(isSameOrigin(req('https://erp.example.in', { host: 'web:3000', 'x-forwarded-host': 'erp.example.in' }))).toBe(true);
    vi.stubEnv('APP_ORIGIN', 'https://erp.example.in');
    expect(isSameOrigin(req('https://erp.example.in', { host: 'web:3000' }))).toBe(true);
  });
  it('refuses a missing, malformed or foreign Origin', () => {
    expect(isSameOrigin(req(null, { host: 'localhost:3200' }))).toBe(false);
    expect(isSameOrigin(req('null', { host: 'localhost:3200' }))).toBe(false);
    expect(isSameOrigin(req('https://evil.example', { host: 'localhost:3200' }))).toBe(false);
    expect(isSameOrigin(req('https://evil.example', { host: 'web:3000', 'x-forwarded-host': 'erp.example.in' }))).toBe(false);
  });
});
