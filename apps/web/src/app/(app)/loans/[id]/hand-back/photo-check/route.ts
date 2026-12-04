// Stage 10 · D: POST multipart — the giver's photos of the gold about to go back (1–4), compared with the pledge photos
// (checkReturnPhotos). Same guards as the other photo routes: same-origin, session, multipart only, the body counted.
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { getAiProvider } from '@mmgc/ai';
import { checkReturnPhotos } from '@mmgc/lending';
import { DomainError, ValidationError, errorSummary } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';
const BODY_CAP = 4 * 10 * 1024 * 1024 + 256 * 1024;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const t = await getTranslations('ai.photos');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  if (!isSameOrigin(req)) return fail(403, t('failed'));
  const auth = await authenticateRoute('custody.handover.give');
  if (!auth.ok) return fail(auth.status, auth.message);
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return fail(415, t('failed'));
  if (Number(req.headers.get('content-length') ?? '0') > BODY_CAP) return fail(413, t('tooLarge'));
  try {
    const raw = await readCappedBody(req.body, BODY_CAP);
    if (raw === null) return fail(413, t('tooLarge'));
    const fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType! } }).formData();
    const files = fd.getAll('file').filter((f): f is File => f instanceof File && f.size > 0);
    if (files.length < 1 || files.length > 4) throw new ValidationError(t('oneToFour'));
    const db = getDb();
    const r = await checkReturnPhotos(db, await getFilesS3(), getAiProvider(db), auth.user.actor, {
      loanId: (await params).id, files: await Promise.all(files.map(async (f) => ({ bytes: new Uint8Array(await f.arrayBuffer()), mime: f.type }))),
    });
    return NextResponse.json({ ok: true, status: r.status });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[hand-back] photo check failed', { ref, error: errorSummary(e) });
    return fail(500, t('failedRef', { ref }));
  }
}
