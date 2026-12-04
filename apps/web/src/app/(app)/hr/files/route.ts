// Stage 9 · B. /hr/files — attendance selfies.
//   POST multipart (file, idempotencyKey) → { ok, fileKey }: a JPEG / PNG / WebP photo of at most 5 MB (metadata stripped),
//        stored under selfies/ (attendance.self).
//   GET  ?event=<id> → the punch's selfie (the person, or MD / OH / HR), private, never a public S3 URL.
// Same guards as /accounts/files; excluded from the proxy matcher with a path boundary (`hr/files(?:/|$)`).
import { randomBytes, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { stripPhotoMetadata } from '@mmgc/lending';
import { locateAttendanceSelfie } from '@mmgc/hrms';
import { DomainError, IdempotencyBusyError, ValidationError, errorSummary, filesBucket, idempotencyPayloadHash, putObject, sniffDocumentMime, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';
import { vaultPhotoResponse } from '@/server/vault-photo';

export const dynamic = 'force-dynamic';
const MAX = 5 * 1024 * 1024;
const BODY_CAP = MAX + 256 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  return vaultPhotoResponse('attendance.self', (actor) => locateAttendanceSelfie(getDb(), actor, q.get('event') ?? ''));
}

export async function POST(req: Request) {
  const t = await getTranslations('expenses.files');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  if (!isSameOrigin(req)) return fail(403, t('failed'));
  const auth = await authenticateRoute('attendance.self');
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
    if (file.size > MAX) throw new ValidationError(t('tooLarge'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniffDocumentMime(bytes);
    if (!mime || mime === 'application/pdf') throw new ValidationError(t('notAllowed'));
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash([...fd.entries()].map(([n, v]) => [n, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const));
    const r = await withIdempotency(getDb(), actor, key, 'attendance.selfie', async () => {
      const fileKey = `selfies/${randomUUID()}.${EXT[mime]}`;
      await putObject(s3, filesBucket(), fileKey, stripPhotoMetadata(bytes, mime), mime);
      return { fileKey };
    }, { payloadHash });
    return NextResponse.json({ ok: true, fileKey: r.fileKey });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof IdempotencyBusyError) return NextResponse.json({ ok: false, message: e.message }, { status: 503, headers: { 'Retry-After': '2', 'Cache-Control': 'no-store' } });
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    console.error('[hr] selfie upload failed', { ref: randomBytes(4).toString('hex').toUpperCase(), error: errorSummary(e) });
    return fail(500, t('failed'));
  }
}
