// Owner: Stage 5 track A. POST /takeovers/receipts — multipart. Two uses (chosen by the URL, never by the body, so the
// permission is checked before the body is read):
//   /takeovers/receipts                  a lender receipt photo of a draft takeover's lender loan (takeover.raise),
//                                        optionally read by the AI first (takeover.aiReadReceipts) — storeReceipt;
//   /takeovers/receipts?purpose=proof    the proof of a lender's payment account (lenderAccounts.record).
// Excluded from the proxy matcher (`takeovers/receipts(?:/|$)`), so this route sets its own guards: same-origin, session,
// permission, multipart only, the body counted while read, type sniffed + metadata stripped (service), keyed
// (withIdempotency), and a 500 that shows the logged reference.
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { getAiProvider } from '@mmgc/ai';
import { DomainError, ValidationError, errorSummary, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { RECEIPT_MAX_BYTES, recordCollection, storeCollectionPhoto, storeFundingProof, storeLenderAccountProof, storeReceipt, uploadLenderPayoutProof, type ReceiptReader } from '@mmgc/takeovers';
import { attachPayoutProof } from '@mmgc/lending';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

const BODY_CAP = RECEIPT_MAX_BYTES + 256 * 1024;

export async function POST(req: Request) {
  const t = await getTranslations('takeovers.receiptRoute');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  if (!isSameOrigin(req)) return fail(403, t('failed'));
  const purpose = new URL(req.url).searchParams.get('purpose');
  const proof = purpose === 'proof';
  const payoutProof = purpose === 'payoutProof';
  const collection = purpose === 'collection';
  const fundingProof = purpose === 'fundingProof';
  const auth = await authenticateRoute(proof ? 'lenderAccounts.record' : payoutProof ? 'takeover.pay.prepare' : fundingProof ? 'takeoverFunding.repayment.record' : collection ? 'takeover.collect' : 'takeover.raise');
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
    const key = fd.get(IDEMPOTENCY_FIELD);
    if (!(file instanceof File) || file.size === 0 || typeof key !== 'string') throw new ValidationError(t('failed'));
    if (file.size > RECEIPT_MAX_BYTES) throw new ValidationError(t('tooLarge'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const s3 = await getFilesS3();
    const db = getDb();
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    if (collection) {
      // Stage 5 C: the runner's collection at the lender — the lot photo stored under the new lot's id, then COLLECTION.
      const takeoverId = String(fd.get('takeoverId') ?? '');
      const lotId = String(fd.get('lotId') ?? '');
      const grams = String(fd.get('weightGrams') ?? '').trim();
      if (!/^\d+(\.\d{1,3})?$/.test(grams)) throw new ValidationError('Enter the weight in grams, like 20.350.');
      const [whole, frac = ''] = grams.split('.');
      const weighedGrossMg = Number(whole) * 1000 + Number(frac.padEnd(3, '0'));
      const lat = Number(fd.get('lat')); const lng = Number(fd.get('lng'));
      const geo = fd.get('lat') ? { status: 'OK' as const, lat, lng, accuracyM: Number(fd.get('accuracyM')) || null } : { status: 'UNAVAILABLE' as const, reason: null };
      const r = await withIdempotency(db, actor, key, 'takeovers.collection', async (tx) => {
        const { key: photoKey } = await storeCollectionPhoto(tx, s3, actor, { takeoverId, lotId, file: { bytes } });
        return recordCollection(tx, actor, { takeoverId, lotId, weighedGrossMg, photoKeys: [photoKey], weighedOutside: fd.get('weighedOutside') === 'true', clientActionId: null, deviceRecordedAt: null, geo });
      }, { payloadHash });
      return NextResponse.json({ ok: true, frozen: r.frozen });
    }
    if (fundingProof) {
      // Stage 5 D: the new lender's transfer slip, filed as the customer's payment proof (chosen in the repayment form).
      const fundingId = String(fd.get('fundingId') ?? '');
      const r = await withIdempotency(db, actor, key, 'takeovers.fundingProof', (tx) => storeFundingProof(tx, s3, actor, { fundingId, file: { bytes, name: file.name } }), { payloadHash });
      return NextResponse.json({ ok: true, documentId: r.documentId });
    }
    if (payoutProof) {
      // Stage 5 B: the preparer's transfer slip of a lender payout — stored, then attached to the prepared payout (one key).
      const payoutId = String(fd.get('payoutId') ?? '');
      const version = Number(fd.get('version') ?? '0');
      const r = await withIdempotency(db, actor, key, 'takeovers.payoutProof', async (tx) => {
        const { documentId } = await uploadLenderPayoutProof(tx, s3, actor, { payoutId, file: { bytes, mime: file.type, name: file.name } });
        await attachPayoutProof(tx, actor, { payoutId, expectedVersion: version, proofDocumentId: documentId });
        return { documentId };
      }, { payloadHash });
      return NextResponse.json({ ok: true, documentId: r.documentId });
    }
    if (proof) {
      const lenderId = String(fd.get('lenderId') ?? '');
      const r = await withIdempotency(db, actor, key, 'takeovers.lenderAccountProof', () => storeLenderAccountProof(s3, actor, { lenderId, file: { bytes, mime: file.type } }), { payloadHash });
      return NextResponse.json({ ok: true, proofFileKey: r.proofFileKey });
    }
    const lenderLoanId = String(fd.get('lenderLoanId') ?? '');
    const readWithAi = fd.get('readWithAi') === 'true';
    const isDuplicate = fd.get('isDuplicate') === 'true';
    const ai = readWithAi ? (getAiProvider(db) as unknown as ReceiptReader | null) : null;
    const r = await withIdempotency(db, actor, key, 'takeovers.receipt', (tx) => storeReceipt(tx, s3, actor, { lenderLoanId, file: { bytes, mime: file.type }, isDuplicate, readWithAi, ai }), { payloadHash });
    return NextResponse.json({ ok: true, receiptId: r.receiptId, documentId: r.documentId, aiRead: r.aiRead });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[takeovers] receipt upload failed', { ref, error: errorSummary(e) });
    return fail(500, t('failedRef', { ref }));
  }
}
