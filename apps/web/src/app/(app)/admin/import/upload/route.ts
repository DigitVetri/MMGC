/**
 * Upload of an import file (≤ 20 MB). A route handler, not a server action: server actions cap request bodies at
 * 1 MB. Not idempotency-keyed (documented exception): the same file is recognised by its sha256 and returns the
 * batch it already created, so a double submit or retry never creates a second batch.
 * CSRF: the session cookie is SameSite=Lax (not sent on cross-site POSTs) and the Origin must be this app.
 */
import { createImportBatch, IMPORT_MAX_BYTES } from '@mmgc/imports';
import { ValidationError } from '@mmgc/platform';
import { runAction } from '@/server/action';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { importS3 } from '../_lib/s3';

export const dynamic = 'force-dynamic';

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  const expected = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : new URL(req.url).origin;
  return origin === expected;
}

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return Response.json({ status: 'error', message: 'This upload did not come from this app.' }, { status: 403 });
  const length = Number(req.headers.get('content-length') ?? '0');
  if (length > IMPORT_MAX_BYTES + 64 * 1024) {
    return Response.json({ status: 'error', message: 'The file is larger than 20 MB. Remove sheets you do not need, or split it, and upload again.' }, { status: 413 });
  }
  const state = await runAction(async () => {
    const user = await requireUser({ permission: 'import.run', forAction: true });
    const fd = await req.formData();
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new ValidationError('Choose a file first.', { file: 'Choose a file' });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const r = await createImportBatch(getDb(), importS3(), user.actor, { bytes, name: file.name, mime: file.type });
    return { data: r };
  });
  return Response.json(state, { status: state.status === 'ok' ? 200 : 400 });
}
