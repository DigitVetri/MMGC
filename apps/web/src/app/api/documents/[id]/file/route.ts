// Owner: T3. Secure document download: signed-in staff, permission + branch scope (getDocumentFile), and a
// short-lived link token bound to the document and the staff member. Never cached; no public S3 URLs.
import { getDocumentFile } from '@mmgc/kyc';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3, routeError, routeTranslations, verifyDocumentLink } from '@/server/documents';

export const dynamic = 'force-dynamic';

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/** RFC 6266: an ASCII fallback plus the UTF-8 name. */
function disposition(kind: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await routeTranslations('documents');
  const auth = await authenticateRoute('customers.view');
  if (!auth.ok) return text(auth.message, auth.status);
  const url = new URL(req.url);
  const link = verifyDocumentLink(url.searchParams.get('t'), id, auth.user.actor.staffId);
  if (link !== 'OK') return text(t(link === 'EXPIRED' ? 'errors.linkExpired' : 'errors.refused'), 403);
  try {
    const f = await getDocumentFile(getDb(), await getFilesS3(), auth.user.actor, id);
    // Images open in the browser; PDFs download unless the view link asks for ?inline=1 (M-7). ?download=1 always downloads.
    const inline = url.searchParams.get('download') !== '1' && (f.mime.startsWith('image/') || url.searchParams.get('inline') === '1');
    const headers: Record<string, string> = {
      'Content-Type': f.mime,
      'Content-Disposition': disposition(inline ? 'inline' : 'attachment', f.name),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    // Images get a locked-down policy; PDFs are left to the browser's own viewer.
    if (f.mime.startsWith('image/')) headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'";
    // getObjectBytes returns an ArrayBuffer-backed array: no copy needed.
    return new Response(f.bytes as Uint8Array<ArrayBuffer>, { headers });
  } catch (e) {
    const { status, body } = await routeError(e);
    return text(body.message, status);
  }
}
