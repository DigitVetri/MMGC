// Owner: 3b track D. Upload of the photo of the signed consent form (a route handler: server actions cap the body at
// 1 MB). As the payout-proof route: same-origin, multipart only (415), the body counted while read (413 past the cap),
// the session + purchase.request checked, and the form's idempotencyKey makes a retry return the first result. The
// document row and the purchase's consent commit with the key in one transaction (I6); the stored object is removed
// again if that transaction fails.
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { randomBytes } from 'node:crypto';
import { CONSENT_PHOTO_MAX_BYTES, discardUncommittedProof, recordConsent, uploadConsentPhoto } from '@mmgc/lending';
import { DomainError, ValidationError, errorSummary, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

const BODY_CAP = CONSENT_PHOTO_MAX_BYTES + 256 * 1024;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: purchaseId } = await params;
  const t = await getTranslations('purchase');
  const fail = (status: number, message: string, fieldErrors?: Record<string, string>) => NextResponse.json({ ok: false, message, fieldErrors }, { status });
  if (!isSameOrigin(req)) return fail(403, t('consent.uploadFailed'));
  const auth = await authenticateRoute('purchase.request');
  if (!auth.ok) return fail(auth.status, auth.message);
  const { actor } = auth.user;
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return fail(415, t('consent.uploadFailed'));
  if (Number(req.headers.get('content-length') ?? '0') > BODY_CAP) return fail(413, t('consent.tooLarge'), { file: t('consent.tooLarge') });
  let discard: (() => Promise<void>) | undefined;
  try {
    const raw = await readCappedBody(req.body, BODY_CAP);
    if (raw === null) return fail(413, t('consent.tooLarge'), { file: t('consent.tooLarge') });
    let fd: FormData;
    try {
      fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType! } }).formData();
    } catch {
      throw new ValidationError(t('consent.uploadFailed'), { file: t('consent.uploadFailed') });
    }
    const file = fd.get('file');
    const key = fd.get(IDEMPOTENCY_FIELD);
    const expectedVersion = Number(fd.get('expectedVersion'));
    if (!(file instanceof File) || file.size === 0 || typeof key !== 'string' || !Number.isInteger(expectedVersion)) {
      throw new ValidationError(t('consent.uploadFailed'), { file: t('consent.uploadFailed') });
    }
    if (file.size > CONSENT_PHOTO_MAX_BYTES) throw new ValidationError(t('consent.tooLarge'), { file: t('consent.tooLarge') });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const db = getDb();
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash(
      [['purchaseId', purchaseId] as const, ...[...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const)],
    );
    const r = await withIdempotency(db, actor, key, 'purchase.consent', async (tx) => {
      const { documentId } = await uploadConsentPhoto(tx, s3, actor, { purchaseId, file: { bytes, mime: file.type, name: file.name } }, {
        onStored: (s3Key) => { discard = () => discardUncommittedProof(db, s3, s3Key); },
      });
      await recordConsent(tx, actor, { purchaseId, documentId, expectedVersion });
      return { documentId };
    }, { payloadHash });
    return NextResponse.json({ ok: true, documentId: r.documentId });
  } catch (e) {
    if (discard) await discard();
    if (e instanceof ValidationError) return fail(400, e.message, e.fieldErrors);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[purchase] consent upload failed', { ref, error: errorSummary(e) });
    return fail(500, t('consent.uploadFailedRef', { ref }));
  }
}
