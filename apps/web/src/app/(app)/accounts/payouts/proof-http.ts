// Owner: 3a track D. Minimal HTTP helpers for the payment-proof routes. Stage 2's shared upload helpers
// (@/server/documents) replace these at integration (T7).
import { safeFileName } from '@mmgc/lending';

export const isMultipart = (contentType: string | null) => /^multipart\/form-data;\s*boundary=/i.test(contentType ?? '');

/** Reads the request body, counting bytes as they arrive (also chunked bodies); null once it passes `cap`. */
export async function readCappedBody(req: Request, cap: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

/**
 * Response headers for a stored proof: images are shown inline; PDFs download unless `inline` is asked for; the file is
 * same-origin only, never sniffed, never cached, and cannot run anything (CSP default-src 'none', sandbox).
 */
export function proofResponseHeaders(mime: string, name: string, inline: boolean): Record<string, string> {
  const disposition = mime === 'application/pdf' && !inline ? 'attachment' : 'inline';
  return {
    'content-type': mime,
    'content-disposition': `${disposition}; filename="${safeFileName(name, 'payment-proof')}"`,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  };
}
