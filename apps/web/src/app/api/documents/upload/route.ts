// Owner: T3. Multipart upload of a customer document (a route handler: server actions cap the body at 1 MB).
// D3: the form carries an idempotencyKey like every mutating form, applied here with withIdempotency.
// Size: the body is counted while it is read (also for chunked requests without Content-Length) and refused above
// UPLOAD_BODY_CAP; deployment must let this route's bodies through the proxy (see the T3 report).
import { NextResponse } from 'next/server';
import { DOCUMENT_TYPES, type DocumentType } from '@mmgc/domain';
import { DOCUMENT_MAX_BYTES, uploadCustomerDocument } from '@mmgc/kyc';
import { ValidationError, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { getDb } from '@/server/db';
import {
  UPLOAD_BODY_CAP, authenticateRoute, getFilesS3, isSameOrigin, readCappedBody, routeError, routeTranslations,
} from '@/server/documents';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const t = await routeTranslations('documents');
  if (!isSameOrigin(req)) return NextResponse.json({ ok: false, message: t('errors.refused') }, { status: 403 });
  const auth = await authenticateRoute('documents.upload');
  if (!auth.ok) return NextResponse.json({ ok: false, message: auth.message }, { status: auth.status });
  const tooLarge = () => NextResponse.json({ ok: false, message: t('upload.tooLarge'), fieldErrors: { file: t('upload.tooLarge') } }, { status: 413 });
  const contentType = req.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data;\s*boundary=/i.test(contentType)) {
    return NextResponse.json({ ok: false, message: t('upload.failed') }, { status: 415 });
  }
  if (Number(req.headers.get('content-length') ?? '0') > UPLOAD_BODY_CAP) return tooLarge();
  try {
    const raw = await readCappedBody(req, UPLOAD_BODY_CAP);
    if (raw === null) return tooLarge();
    let fd: FormData;
    try {
      fd = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { 'content-type': contentType } }).formData();
    } catch {
      throw new ValidationError(t('upload.failed'));
    }
    const field = (k: string) => {
      const v = fd.get(k);
      return typeof v === 'string' ? v : '';
    };
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new ValidationError(t('upload.noFile'), { file: t('upload.noFile') });
    if (file.size > DOCUMENT_MAX_BYTES) throw new ValidationError(t('upload.tooLarge'), { file: t('upload.tooLarge') });
    const type = field('type');
    if (!(DOCUMENT_TYPES as readonly string[]).includes(type)) throw new ValidationError(t('upload.noType'), { type: t('upload.noType') });
    const key = field(IDEMPOTENCY_FIELD);
    if (!key) throw new ValidationError(t('errors.refused'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const db = getDb();
    const s3 = await getFilesS3();
    const actor = auth.user.actor;
    // Same payload-hash rule as gatedAction: a reused key with different values (or another file) is refused.
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    // I6: the document row and the idempotency key commit in one transaction.
    const result = await withIdempotency(db, actor, key, 'documents.upload', (tx) =>
      uploadCustomerDocument(tx, s3, actor, {
        customerId: field('customerId'),
        type: type as DocumentType,
        file: { bytes, mime: file.type, name: file.name },
        expiryDate: field('expiryDate') || null,
        source: 'MANUAL',
      }), { payloadHash });
    return NextResponse.json({ ok: true, documentId: result.documentId, version: result.version });
  } catch (e) {
    const { status, body } = await routeError(e);
    return NextResponse.json(body, { status });
  }
}
