// Owner: 3a track D. Upload of a bank / UPI payment proof (a route handler: server actions cap the body at 1 MB).
// Same-origin only; the session and payout.prepare are checked; the form's idempotencyKey makes a retry return the
// first result (withIdempotency, bound to the submitted values).
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { PAYMENT_PROOF_MAX_BYTES, uploadPayoutProof } from '@mmgc/lending';
import { DomainError, ValidationError, can, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { env } from '@/server/env';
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
  const length = Number(req.headers.get('content-length') ?? 'NaN');
  if (!Number.isFinite(length) || length > BODY_CAP) return fail(413, t('proofTooLarge'), { proof: t('proofTooLarge') });
  try {
    const fd = await req.formData();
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
    const r = await withIdempotency(db, actor, key, 'payout.proof', () =>
      uploadPayoutProof(db, s3, actor, { requestId, file: { bytes, mime: file.type, name: file.name } }), { payloadHash });
    return NextResponse.json({ ok: true, documentId: r.documentId });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message, e.fieldErrors);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    console.error('[payout] proof upload failed', { name: e instanceof Error ? e.name : typeof e });
    return fail(500, t('proofFailed'));
  }
}
