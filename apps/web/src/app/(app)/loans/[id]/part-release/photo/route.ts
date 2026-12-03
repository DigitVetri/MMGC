// Owner: 3b track C. POST multipart: one new reference photo of the jewels kept by an approved part release
// (uploadPartReleasePhoto). Same rules as the payout lot photo: same-origin, session, partRelease.request, multipart
// only, the body counted while read, keyed (withIdempotency). The phone scales the photo down before sending.
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { PART_RELEASE_PHOTO_MAX_BYTES, uploadPartReleasePhoto } from '@mmgc/lending';
import { DomainError, ValidationError, errorSummary, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

const BODY_CAP = PART_RELEASE_PHOTO_MAX_BYTES + 256 * 1024;

export async function POST(req: Request) {
  const t = await getTranslations('partRelease.complete');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  if (!isSameOrigin(req)) return fail(403, t('photoFailed'));
  const auth = await authenticateRoute('partRelease.request');
  if (!auth.ok) return fail(auth.status, auth.message);
  const { actor } = auth.user;
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return fail(415, t('photoFailed'));
  if (Number(req.headers.get('content-length') ?? '0') > BODY_CAP) return fail(413, t('photoTooLarge'));
  try {
    const raw = await readCappedBody(req.body, BODY_CAP);
    if (raw === null) return fail(413, t('photoTooLarge'));
    let fd: FormData;
    try {
      fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType! } }).formData();
    } catch {
      throw new ValidationError(t('photoFailed'));
    }
    const file = fd.get('file');
    const requestId = fd.get('requestId');
    const key = fd.get(IDEMPOTENCY_FIELD);
    if (!(file instanceof File) || file.size === 0 || typeof requestId !== 'string' || typeof key !== 'string') throw new ValidationError(t('photoFailed'));
    if (file.size > PART_RELEASE_PHOTO_MAX_BYTES) throw new ValidationError(t('photoTooLarge'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    const r = await withIdempotency(getDb(), actor, key, 'partRelease.photo', (tx) => uploadPartReleasePhoto(tx, s3, actor, { requestId, file: { bytes } }), { payloadHash });
    return NextResponse.json({ ok: true, key: r.key });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    // Final review P-M2: the reference is shown, so staff can quote it to IT.
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[part-release] photo upload failed', { ref, error: errorSummary(e) });
    return fail(500, t('photoFailedRef', { ref }));
  }
}
