/**
 * Reads a request body with a hard cap, counting bytes as they arrive — also for chunked bodies without a
 * Content-Length header — and cancels the stream as soon as the cap is passed.
 */
export class BodyTooLargeError extends Error {
  constructor() {
    super('The file is larger than 20 MB. Remove sheets you do not need, or split it, and upload again.');
    this.name = 'BodyTooLargeError';
  }
}

export async function readCappedBody(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLargeError();
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** Only multipart/form-data uploads are accepted. */
export const isMultipart = (contentType: string | null) => /^multipart\/form-data;\s*boundary=/i.test(contentType ?? '');
