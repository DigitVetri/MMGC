/**
 * Upload of an import file (≤ 20 MB). A route handler, not a server action: server actions cap request bodies at
 * 1 MB. Not idempotency-keyed (documented exception): the same file is recognised by its sha256 and returns the
 * batch it already created, so a double submit or retry never creates a second batch.
 * CSRF: the session cookie is SameSite=Lax (not sent on cross-site POSTs) and the Origin must be this app.
 * The user is authenticated first; only then is the body read, with a counting cap (also without Content-Length).
 * Reading the workbook runs in a worker thread.
 */

const BODY_CAP = IMPORT_MAX_BYTES + 64 * 1024;
import { IMPORT_MAX_BYTES } from '@mmgc/imports';
import { ValidationError } from '@mmgc/platform';
import { runAction } from '@/server/action';
import { requireUser } from '@/server/session';
import { runInWorker } from '../_lib/jobs';
import { routeTranslations } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  // Minor 11: every message from messages/en/import.json; unexpected errors are logged by runAction as name + code +
  // a reference, and the person is shown the reference to quote.
  const t = await routeTranslations('import');
  if (!isSameOrigin(req)) return Response.json({ status: 'error', message: t('route.notThisApp') }, { status: 403 });
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return Response.json({ status: 'error', message: t('route.notMultipart') }, { status: 415 });
  // Only a declared size is checked before signing in is verified; the body itself is read after requireUser.
  const length = Number(req.headers.get('content-length') ?? '0');
  if (length > BODY_CAP) return Response.json({ status: 'error', message: t('route.tooLarge') }, { status: 413 });
  let tooLarge = false;
  const state = await runAction(async () => {
    const user = await requireUser({ permission: 'import.run', forAction: true });
    const body = await readCappedBody(req.body, BODY_CAP);
    if (body === null) {
      tooLarge = true;
      throw new ValidationError(t('route.tooLarge'), { file: t('route.tooLarge') });
    }
    const fd = await new Response(body, { headers: { 'content-type': contentType! } }).formData();
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new ValidationError(t('route.noFile'), { file: t('route.noFileField') });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const r = await runInWorker<{ batchId: string; existing: boolean }>({ kind: 'upload', actor: user.actor, file: { bytes, name: file.name, mime: file.type } });
    return { data: r };
  });
  if (tooLarge) return Response.json(state, { status: 413 });
  return Response.json(state, { status: state.status === 'ok' ? 200 : 400 });
}
