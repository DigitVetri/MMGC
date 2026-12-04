// Stage 8 · D. /accounts/files — an expense's bill and a journal's supporting document.
//   POST multipart (file, idempotencyKey) ?for=expense|journal → { ok, fileKey }: a JPEG / PNG / WebP photo (metadata
//        stripped) or a PDF of at most 10 MB, stored under expenses/ or journals/ (expenses.submit / journals.prepare).
//   GET  ?expense=<id> | ?journal=<id> → the file (expenses.view / journals.view), private, never a public S3 URL.
// Same guards as /funding/files; excluded from the proxy matcher with a path boundary (`accounts/files(?:/|$)`).
import { randomBytes, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { stripPhotoMetadata } from '@mmgc/lending';
import { locateExpenseBill, locateJournalDocument } from '@mmgc/ledger';
import { DomainError, IdempotencyBusyError, ValidationError, errorSummary, filesBucket, idempotencyPayloadHash, putObject, sniffDocumentMime, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';
import { vaultPhotoResponse } from '@/server/vault-photo';

export const dynamic = 'force-dynamic';
const MAX = 10 * 1024 * 1024;
const BODY_CAP = MAX + 256 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  if (q.has('journal')) return vaultPhotoResponse('journals.view', (actor) => locateJournalDocument(getDb(), actor, q.get('journal') ?? ''));
  return vaultPhotoResponse('expenses.view', (actor) => locateExpenseBill(getDb(), actor, q.get('expense') ?? ''));
}

export async function POST(req: Request) {
  const t = await getTranslations('expenses.files');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  if (!isSameOrigin(req)) return fail(403, t('failed'));
  const forJournal = new URL(req.url).searchParams.get('for') === 'journal';
  const auth = await authenticateRoute(forJournal ? 'journals.prepare' : 'expenses.submit');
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
    if (!mime) throw new ValidationError(t('notAllowed'));
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash([...fd.entries()].map(([n, v]) => [n, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const));
    const r = await withIdempotency(getDb(), actor, key, forJournal ? 'journals.file' : 'expenses.file', async () => {
      const fileKey = `${forJournal ? 'journals' : 'expenses'}/${randomUUID()}.${EXT[mime]}`;
      await putObject(s3, filesBucket(), fileKey, mime === 'application/pdf' ? bytes : stripPhotoMetadata(bytes, mime), mime);
      return { fileKey };
    }, { payloadHash });
    return NextResponse.json({ ok: true, fileKey: r.fileKey });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof IdempotencyBusyError) return NextResponse.json({ ok: false, message: e.message }, { status: 503, headers: { 'Retry-After': '2', 'Cache-Control': 'no-store' } });
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    console.error('[accounts] file upload failed', { ref: randomBytes(4).toString('hex').toUpperCase(), error: errorSummary(e) });
    return fail(500, t('failed'));
  }
}
