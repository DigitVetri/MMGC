import 'server-only';
// Owner: 3a track F. Serves one file of a loan (a linked document, a jewel photo, a lot reference photo) to signed-in
// staff with loans.view in the loan's branch. Never cached, never a public S3 URL; errors carry no file or customer data.
import { getTranslations } from 'next-intl/server';
import { getLoanFile, type LoanFileRef } from '@mmgc/lending';
import { DomainError, ForbiddenError, NotFoundError, filesBucket, getObjectBytes, s3FromEnv } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/** RFC 6266: an ASCII fallback plus the UTF-8 name. */
function disposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export async function loanFileResponse(loanId: string, ref: LoanFileRef, opts: { download?: boolean } = {}): Promise<Response> {
  const user = await requireUser({ permission: 'loans.view', forAction: true }).catch((e: unknown) => {
    if (e instanceof ForbiddenError) return null;
    throw e;
  });
  const t = await getTranslations('goldLoan');
  if (!user) return text(t('files.forbidden'), 403);
  try {
    const f = await getLoanFile(getDb(), user.actor, loanId, ref);
    const bytes = await getObjectBytes(s3FromEnv(), filesBucket(), f.s3Key);
    const image = f.mime.startsWith('image/');
    const headers: Record<string, string> = {
      'Content-Type': f.mime,
      'Content-Disposition': disposition(image && !opts.download ? 'inline' : 'attachment', f.fileName),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (image) headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'";
    return new Response(bytes as Uint8Array<ArrayBuffer>, { headers });
  } catch (e) {
    if (e instanceof NotFoundError || (e as { name?: string } | null)?.name === 'NoSuchKey') return text(t('files.notFound'), 404);
    if (e instanceof DomainError) return text(e.message, 400);
    const ref = crypto.randomUUID().slice(0, 8).toUpperCase();
    console.error('[loans] file failed', { name: e instanceof Error ? e.name : typeof e, ref });
    return text(t('files.failed', { ref }), 500);
  }
}

/** "1", "2" … → 1, 2 …; anything else → 0 (not found). */
export const photoIndex = (n: string): number => (/^[1-9]\d{0,2}$/.test(n) ? Number(n) : 0);
