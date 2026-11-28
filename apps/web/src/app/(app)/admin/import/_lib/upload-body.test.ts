import { describe, expect, it } from 'vitest';
import { BodyTooLargeError, isMultipart, readCappedBody } from './upload-body';

function chunked(chunks: number, size: number): { stream: ReadableStream<Uint8Array>; pulled: () => number } {
  let n = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (n >= chunks) return c.close();
      n++;
      c.enqueue(new Uint8Array(size).fill(65));
    },
  });
  return { stream, pulled: () => n };
}

describe('capped upload body', () => {
  it('reads a chunked body (no Content-Length) under the cap', async () => {
    const { stream } = chunked(4, 1000);
    expect((await readCappedBody(stream, 5000)).byteLength).toBe(4000);
  });
  it('stops reading as soon as the cap is passed', async () => {
    const { stream, pulled } = chunked(1000, 1000);
    await expect(readCappedBody(stream, 5000)).rejects.toThrow(BodyTooLargeError);
    expect(pulled()).toBeLessThan(10);
  });
  it('requires multipart/form-data', () => {
    expect(isMultipart('multipart/form-data; boundary=----x')).toBe(true);
    expect(isMultipart('application/octet-stream')).toBe(false);
    expect(isMultipart(null)).toBe(false);
  });
});
