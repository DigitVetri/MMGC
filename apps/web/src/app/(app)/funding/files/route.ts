// Stage 7 · A / B. /funding/files — an IPM member's files; a pledge's receipt and release slip (?for=pledge / ?pledge=).
//   POST multipart (file, memberId, idempotencyKey) → { ok, fileKey }: stores one KYC / agreement / account-proof file
//        (ipm.manage; storeIpmMemberFile sniffs the type and strips photo metadata). Same guards as the custody photo
//        route: same-origin, session, multipart only, the body counted while read, withIdempotency bound to the payload.
//   GET  ?member=<id>&kind=kyc&n=1 | kind=agreement | kind=account&account=<id> → the file (ipm.view, branch-scoped),
//        through vaultPhotoResponse (private, no-store; never a public S3 URL).
// Excluded from the proxy matcher with a path boundary (`funding/files(?:/|$)`).
import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getTranslations } from 'next-intl/server';
import { IPM_FILE_MAX_BYTES, locateInvestorFile, locateIpmMemberFile, locatePledgeFile, locatePledgeOpeningFile, storeInvestorFile, storeIpmMemberFile, storePledgeFile, type InvestorFileRef, type IpmFileRef } from '@mmgc/funding';
import { DomainError, IdempotencyBusyError, ValidationError, errorSummary, idempotencyPayloadHash, withIdempotency } from '@mmgc/platform';
import { IDEMPOTENCY_FIELD } from '@/lib/idempotency';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { isMultipart, isSameOrigin, readCappedBody } from '@/server/route-guards';
import { photoIndex, vaultPhotoResponse } from '@/server/vault-photo';

export const dynamic = 'force-dynamic';

const BODY_CAP = IPM_FILE_MAX_BYTES + 256 * 1024;

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  // Stage 7 · B: ?pledge=<id>&kind=receipt|slip — a pledge's institution receipt or release slip (pledges.view); B2:
  // kind=renewal|interest|notice&item=<id> — a renewal receipt, an interest payment slip, an institution's notice.
  // B2b: ?opening=<id> — the institution's statement of an opening pledge (pledges.view).
  // Stage 7 · D: ?investor=<id>&kind=kyc&n=1 | kind=form15 | kind=account&account=<id> (investors.view).
  if (q.has('investor')) {
    const investorId = q.get('investor') ?? '';
    const k = q.get('kind');
    const ref: InvestorFileRef = k === 'form15' ? { investorId, kind: 'form15' } : k === 'payout' ? { investorId, kind: 'payout', payoutId: q.get('payout') ?? '' }
      : k === 'opening' ? { investorId, kind: 'opening', investmentId: q.get('investment') ?? '' }
      : k === 'account' ? { investorId, kind: 'account', accountId: q.get('account') ?? '' }
      : { investorId, kind: 'kyc', n: photoIndex(q.get('n') ?? '') };
    return vaultPhotoResponse('investors.view', (actor) => locateInvestorFile(getDb(), actor, ref));
  }
  if (q.has('opening')) return vaultPhotoResponse('pledges.view', (actor) => locatePledgeOpeningFile(getDb(), actor, q.get('opening') ?? ''));
  if (q.has('pledge')) {
    const KINDS = ['receipt', 'slip', 'renewal', 'interest', 'notice'] as const;
    const kind = KINDS.find((k) => k === q.get('kind')) ?? 'receipt';
    const ref = { pledgeId: q.get('pledge') ?? '', kind, itemId: q.get('item') ?? undefined };
    return vaultPhotoResponse('pledges.view', (actor) => locatePledgeFile(getDb(), actor, ref));
  }
  const memberId = q.get('member') ?? '';
  const kind = q.get('kind');
  const ref: IpmFileRef = kind === 'agreement' ? { memberId, kind }
    : kind === 'account' ? { memberId, kind, accountId: q.get('account') ?? '' }
    : kind === 'statement' ? { memberId, kind, statementId: q.get('statement') ?? '' }
    : { memberId, kind: 'kyc', n: photoIndex(q.get('n') ?? '') };
  return vaultPhotoResponse('ipm.view', (actor) => locateIpmMemberFile(getDb(), actor, ref));
}

export async function POST(req: Request) {
  const t = await getTranslations('funding.files');
  const fail = (status: number, message: string) => NextResponse.json({ ok: false, message }, { status });
  if (!isSameOrigin(req)) return fail(403, t('failed'));
  // Stage 7 · B: ?for=pledge — a pledge's receipt / release slip (the service lets the Banker or Accounts store it).
  const forParam = new URL(req.url).searchParams.get('for');
  const forPledge = forParam === 'pledge';
  // Stage 7 · D: ?for=investor — an investor's KYC / bank proof (Investment) or Form 15G/15H (Accounts); the service checks.
  const forInvestor = forParam === 'investor';
  const auth = await authenticateRoute(forPledge ? 'pledges.view' : forInvestor ? 'investors.view' : 'ipm.manage');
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
    const ownerId = fd.get(forPledge ? 'pledgeId' : forInvestor ? 'investorId' : 'memberId');
    const key = fd.get(IDEMPOTENCY_FIELD);
    if (!(file instanceof File) || file.size === 0 || typeof ownerId !== 'string' || typeof key !== 'string') throw new ValidationError(t('failed'));
    if (file.size > IPM_FILE_MAX_BYTES) throw new ValidationError(t('tooLarge'));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const s3 = await getFilesS3();
    const payloadHash = idempotencyPayloadHash(
      [...fd.entries()].map(([name, v]) => [name, typeof v === 'string' ? v : `file:${v.name}:${v.size}:${v.type}`] as const),
    );
    const r = forInvestor
      ? await withIdempotency(getDb(), actor, key, 'funding.investorFile', (tx) => storeInvestorFile(tx, s3, actor, { investorId: ownerId, file: { bytes } }), { payloadHash })
      : forPledge
      ? await withIdempotency(getDb(), actor, key, 'funding.pledgeFile', (tx) => storePledgeFile(tx, s3, actor, { pledgeId: ownerId, file: { bytes }, opening: fd.get('opening') === 'true' }), { payloadHash })
      : await withIdempotency(getDb(), actor, key, 'funding.ipmFile', (tx) => storeIpmMemberFile(tx, s3, actor, { memberId: ownerId, file: { bytes } }), { payloadHash });
    return NextResponse.json({ ok: true, fileKey: r.fileKey });
  } catch (e) {
    if (e instanceof ValidationError) return fail(400, e.message);
    if (e instanceof IdempotencyBusyError) {
      return NextResponse.json({ ok: false, message: e.message }, { status: 503, headers: { 'Retry-After': '2', 'Cache-Control': 'no-store' } });
    }
    if (e instanceof DomainError) return fail(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409, e.message);
    console.error('[funding] file upload failed', { ref: randomBytes(4).toString('hex').toUpperCase(), error: errorSummary(e) });
    return fail(500, t('failed'));
  }
}
