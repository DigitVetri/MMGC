// Owner: Stage 4 track D. POST multipart: an insurance policy document (uploadPolicyFile; insurance.manage, MD).
// The route guards of the lot photo upload: same-origin, session (with pending steps), multipart only, the body counted
// while read (≤ 10 MB + form overhead), withIdempotency + idempotencyPayloadHash. Excluded from the proxy matcher with
// a path boundary (contract), so the proxy does not buffer the body. The type is sniffed from the bytes in the service.
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { POLICY_FILE_MAX_BYTES, uploadPolicyFile } from '@mmgc/custody';
import { DomainError, IdempotencyBusyError, ValidationError, errorSummary, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';

export const dynamic = 'force-dynamic';

const BODY_CAP = POLICY_FILE_MAX_BYTES + 256 * 1024;

export async function POST(req: Request) {
  const t = await getTranslations('insurance.policies');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!isSameOrigin(req)) return fail(403, t('uploadFailed'));
  const auth = await authenticateRoute('insurance.manage');
  if (!auth.ok) return fail(auth.status, auth.message);
  const { actor } = auth.user;
  const contentType = req.headers.get('content-type');
  if (!isMultipart(contentType)) return fail(415, t('uploadFailed'));
  if (Number(req.headers.get('content-length') ?? '0') > BODY_CAP) return fail(413, t('tooLarge'));
  try {
    const raw = await readCappedBody(req.body, BODY_CAP);
    if (raw === null) return fail(413, t('tooLarge'));
    let fd: FormData;
    try {
      fd = await new Response(raw, { headers: { 'content-type': contentType! } }).formData();
    } catch {
      throw new ValidationError(t('uploadFailed'));
    }
    const file = fd.get('file');
    const policyId = fd.get('policyId');
    const key = fd.get(IDEMPOTENCY_FIELD);
    if (!(file instanceof File) || file.size === 0 || typeof policyId !== 'string' || typeof key !== 'string') throw new ValidationError(t('uploadFailed'));
    if (file.size > POLICY_FILE_MAX_BYTES) throw new ValidationError(t('tooLarge'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    await withIdempotency(getDb(), actor, key, 'insurance.policyFile', (tx) =>
      uploadPolicyFile(tx, s3, actor, { policyId, file: { bytes, mime: file.type } }), { payloadHash });
    // The key stays on the server: the page reloads and serves the file through /custody/insurance/<id>/file.
    return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    // The same upload is still being saved by another send (final review I2): "try again", never a refusal for good.
    if (e instanceof IdempotencyBusyError) {
      return NextResponse.json({ ok: false, message: e.message }, { status: 503, headers: { 'Retry-After': '2', 'Cache-Control': 'no-store' } });
    }
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    console.error('[insurance] policy file upload failed', { ref: randomBytes(4).toString('hex').toUpperCase(), error: errorSummary(e) });
    return fail(500, t('uploadFailed'));
  }
}
