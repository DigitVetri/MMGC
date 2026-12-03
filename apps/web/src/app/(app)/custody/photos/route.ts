// Owner: Stage 4 track A. POST multipart: one custody photo of a lot (uploadCustodyPhoto; key custodyPhotoS3Key) — the
// one upload path for every custody photo (hand-over receipts, giver photos, verification, flags; B's audit items and
// opening registrations). A copy of the 3a payout lot-photo route (D-4): same-origin, session (pending sign-in steps
// refused), custody.view (the service checks the permission each scope needs), multipart only, the body counted while
// read, I6 withIdempotency bound to the payload hash. Excluded from the proxy matcher with a path boundary (contract).
// Fields: file, lotId, scopeId, idempotencyKey → { ok, key }.
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { uploadCustodyPhoto } from '@mmgc/custody';
import { LOT_PHOTO_MAX_BYTES } from '@mmgc/lending';
import { DomainError, IdempotencyBusyError, ValidationError, errorSummary, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

const BODY_CAP = LOT_PHOTO_MAX_BYTES + 256 * 1024;

export async function POST(req: Request) {
  const t = await getTranslations('custody.photos');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  if (!isSameOrigin(req)) return fail(403, t('failed'));
  const auth = await authenticateRoute('custody.view');
  if (!auth.ok) return fail(auth.status, auth.message);
  const { actor } = auth.user;
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return fail(415, t('failed'));
  if (Number(req.headers.get('content-length') ?? '0') > BODY_CAP) return fail(413, t('tooLarge'));
  try {
    const raw = await readCappedBody(req.body, BODY_CAP);
    if (raw === null) return fail(413, t('tooLarge'));
    let fd: FormData;
    try {
      fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType! } }).formData();
    } catch {
      throw new ValidationError(t('failed'));
    }
    const file = fd.get('file');
    const lotId = fd.get('lotId');
    const scopeId = fd.get('scopeId');
    const key = fd.get(IDEMPOTENCY_FIELD);
    if (!(file instanceof File) || file.size === 0 || typeof lotId !== 'string' || typeof scopeId !== 'string' || typeof key !== 'string') {
      throw new ValidationError(t('failed'));
    }
    if (file.size > LOT_PHOTO_MAX_BYTES) throw new ValidationError(t('tooLarge'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    const r = await withIdempotency(getDb(), actor, key, 'custody.photo', (tx) =>
      uploadCustodyPhoto(tx, s3, actor, { lotId, scopeId, file: { bytes, mime: file.type } }), { payloadHash });
    return NextResponse.json({ ok: true, key: r.key });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    // The same upload is still being saved by another send (final review I2): "try again", never a refusal for good.
    if (e instanceof IdempotencyBusyError) {
      return NextResponse.json({ ok: false, message: e.message }, { status: 503, headers: { 'Retry-After': '2', 'Cache-Control': 'no-store' } });
    }
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    console.error('[custody] photo upload failed', { ref: randomBytes(4).toString('hex').toUpperCase(), error: errorSummary(e) });
    return fail(500, t('failed'));
  }
}
