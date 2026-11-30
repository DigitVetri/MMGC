// D-4 (Stage 3a integration): one photo of the whole gold lot, taken at the counter by the person checking the payout
// (a route handler: server actions cap the body at 1 MB). Same rules as the proof upload: same-origin, session,
// payout.check, multipart only, the body counted while read; the key goes to "Check and pay" (checkPayout).
// Under /accounts/payouts/proof, so the proxy does not buffer the body (D-6).
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { LOT_PHOTO_MAX_BYTES, uploadPayoutLotPhoto } from '@mmgc/lending';
import { DomainError, ValidationError, errorSummary, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

const BODY_CAP = LOT_PHOTO_MAX_BYTES + 256 * 1024;

export async function POST(req: Request) {
  const t = await getTranslations('payout');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  // Minor 1: Stage 2's route guards (the Origin rule accepts APP_ORIGIN or the request's own host name).
  if (!isSameOrigin(req)) return fail(403, t('lotPhotoFailed'));
  const auth = await authenticateRoute('payout.check');
  if (!auth.ok) return fail(auth.status, auth.message);
  const { actor } = auth.user;
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return fail(415, t('lotPhotoFailed'));
  if (Number(req.headers.get('content-length') ?? '0') > BODY_CAP) return fail(413, t('lotPhotoTooLarge'));
  try {
    const raw = await readCappedBody(req.body, BODY_CAP);
    if (raw === null) return fail(413, t('lotPhotoTooLarge'));
    let fd: FormData;
    try {
      fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType! } }).formData();
    } catch {
      throw new ValidationError(t('lotPhotoFailed'));
    }
    const file = fd.get('file');
    const payoutId = fd.get('payoutId');
    const key = fd.get(IDEMPOTENCY_FIELD);
    if (!(file instanceof File) || file.size === 0 || typeof payoutId !== 'string' || typeof key !== 'string') throw new ValidationError(t('lotPhotoFailed'));
    if (file.size > LOT_PHOTO_MAX_BYTES) throw new ValidationError(t('lotPhotoTooLarge'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    const r = await withIdempotency(getDb(), actor, key, 'payout.lotPhoto', (tx) =>
      uploadPayoutLotPhoto(tx, s3, actor, { payoutId, file: { bytes, mime: file.type } }), { payloadHash });
    return NextResponse.json({ ok: true, key: r.key });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    console.error('[payout] lot photo upload failed', { ref: randomBytes(4).toString('hex').toUpperCase(), error: errorSummary(e) });
    return fail(500, t('lotPhotoFailed'));
  }
}
