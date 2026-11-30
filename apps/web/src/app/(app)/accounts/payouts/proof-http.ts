// Owner: 3a track D. Response headers for a stored payment proof. The upload guards (capped body, multipart, Origin),
// the session check and the S3 client are Stage 2's (@/server/route-guards, @/server/documents; Minor 1).
import { safeFileName } from '@mmgc/lending';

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
