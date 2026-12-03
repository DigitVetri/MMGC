// H (3b integration; track A For H): POST multipart — the UPI / bank payment proof (screenshot or PDF ≤ 10 MB) a cashier
// attaches to a payment on the loan page (uploadPaymentProof: Stage 2 upload rules — type sniffed, photo metadata removed,
// stored under the loan's payment-proof prefix, only its uploader may attach it). Same guards as the other upload routes:
// same-origin, session, payments.post, multipart only, the body counted while read, keyed (withIdempotency).
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { PAYMENT_PROOF_MAX, uploadPaymentProof } from '@mmgc/lending';
import { DomainError, ValidationError, errorSummary, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

const BODY_CAP = PAYMENT_PROOF_MAX + 256 * 1024;

export async function POST(req: Request) {
  const t = await getTranslations('payments.form');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  if (!isSameOrigin(req)) return fail(403, t('proofFailed'));
  const auth = await authenticateRoute('payments.post');
  if (!auth.ok) return fail(auth.status, auth.message);
  const { actor } = auth.user;
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return fail(415, t('proofFailed'));
  if (Number(req.headers.get('content-length') ?? '0') > BODY_CAP) return fail(413, t('proofTooLarge'));
  try {
    const raw = await readCappedBody(req.body, BODY_CAP);
    if (raw === null) return fail(413, t('proofTooLarge'));
    let fd: FormData;
    try {
      fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType! } }).formData();
    } catch {
      throw new ValidationError(t('proofFailed'));
    }
    const file = fd.get('file');
    const loanId = fd.get('loanId');
    const key = fd.get(IDEMPOTENCY_FIELD);
    if (!(file instanceof File) || file.size === 0 || typeof loanId !== 'string' || typeof key !== 'string') throw new ValidationError(t('proofFailed'));
    if (file.size > PAYMENT_PROOF_MAX) throw new ValidationError(t('proofTooLarge'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    const r = await withIdempotency(getDb(), actor, key, 'payments.proof', (tx) => uploadPaymentProof(tx, s3, actor, { loanId, file: { bytes, mime: file.type, name: null } }), { payloadHash });
    return NextResponse.json({ ok: true, documentId: r.documentId });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    // Final review P-M2: the reference is shown, so staff can quote it to IT.
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[payments] proof upload failed', { ref, error: errorSummary(e) });
    return fail(500, t('proofFailedRef', { ref }));
  }
}
