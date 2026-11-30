// Owner: 3a track D. Upload of a bank / UPI payment proof (a route handler: server actions cap the body at 1 MB).
// Multipart only (415 otherwise); the body is counted while read (413 past the cap). Same-origin only; the session and payout.prepare are checked; the form's idempotencyKey makes a retry return the
// first result (withIdempotency, bound to the submitted values).
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { PAYMENT_PROOF_MAX_BYTES, uploadPayoutProof } from '@mmgc/lending';
import { DomainError, ValidationError, can, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { env } from '@/server/env';
import { isMultipart, readCappedBody } from '../proof-http';
import { routeActor } from '../route-auth';
import { payoutS3 } from '../s3';

export const dynamic = 'force-dynamic';

/** Multipart overhead allowance on top of the file limit. */
const BODY_CAP = PAYMENT_PROOF_MAX_BYTES + 256 * 1024;

export async function POST(req: Request) {
  const t = await getTranslations('payout');
  const tc = await getTranslations('common');
  const fail = (status: number, message: string, fieldErrors?: Record<string, string>) => NextResponse.json({ ok: false, message, fieldErrors }, { status });
  const origin = req.headers.get('origin');
  if (!origin || origin !== new URL(env('APP_ORIGIN')).origin) return fail(403, t('proofFailed'));
  const actor = await routeActor();
  if (!actor) return fail(401, t('proofFailed'));
  if (!can(actor, 'payout.prepare')) return fail(403, tc('unexpectedError'));
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return fail(415, t('proofFailed'));
  if (Number(req.headers.get('content-length') ?? '0') > BODY_CAP) return fail(413, t('proofTooLarge'), { proof: t('proofTooLarge') });
  try {
    // Counted while it is read, so a chunked body without Content-Length cannot get past the cap either.
    const raw = await readCappedBody(req, BODY_CAP);
    if (raw === null) return fail(413, t('proofTooLarge'), { proof: t('proofTooLarge') });
    let fd: FormData;
    try {
      fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType! } }).formData();
    } catch {
      throw new ValidationError(t('proofFailed'), { proof: t('proofFailed') });
    }
    const file = fd.get('file');
    const requestId = fd.get('requestId');
    const key = fd.get(IDEMPOTENCY_FIELD);
    if (!(file instanceof File) || file.size === 0 || typeof requestId !== 'string' || typeof key !== 'string') {
      throw new ValidationError(t('proofFailed'), { proof: t('proofFailed') });
    }
    if (file.size > PAYMENT_PROOF_MAX_BYTES) throw new ValidationError(t('proofTooLarge'), { proof: t('proofTooLarge') });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const db = getDb();
    const s3 = await payoutS3();
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    // I6: the document row commits with its idempotency key (the storage write happens before any lock or audit row).
    const r = await withIdempotency(db, actor, key, 'payout.proof', (tx) =>
      uploadPayoutProof(tx, s3, actor, { requestId, file: { bytes, mime: file.type, name: file.name } }), { payloadHash });
    return NextResponse.json({ ok: true, documentId: r.documentId });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message, e.fieldErrors);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    console.error('[payout] proof upload failed', { name: e instanceof Error ? e.name : typeof e });
    return fail(500, t('proofFailed'));
  }
}
