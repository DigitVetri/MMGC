// Owner: T1. POST /api/aadhaar/decode — reads an Aadhaar Secure QR (camera text or an uploaded photo/PDF), verifies it
// and returns the details to the scanner component. Read-only: nothing is stored, so no idempotency key is needed
// (a repeat simply decodes again). A route handler, not a server action, because it takes a file upload and returns
// JSON to a client component; it therefore checks the Origin itself (server actions get that check from Next).
import { randomBytes } from 'node:crypto';
import { can } from '@mmgc/platform';
import { getCurrentUser, requireUser } from '@/server/session';
import { AADHAAR_UPLOAD_MAX_BYTES, type AadhaarScanResponse } from '@/components/aadhaar/scan-types';
import { scanAadhaar } from './scan';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** File limit + room for the multipart envelope and the other fields. */
const MAX_BODY_BYTES = AADHAAR_UPLOAD_MAX_BYTES + 256 * 1024;

function json(body: AadhaarScanResponse, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** Same rule as Next's server-action CSRF check: the Origin's host must be this request's (forwarded) host. */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return false;
  const host = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || req.headers.get('host');
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json({ ok: false, error: 'FORBIDDEN' }, 403);
  if (!(await getCurrentUser())) return json({ ok: false, error: 'SIGNED_OUT' }, 401);
  const user = await requireUser({ forAction: true }); // pending sign-in steps redirect, as on every page
  if (!can(user.roles, 'customers.create') && !can(user.roles, 'customers.edit')) return json({ ok: false, error: 'FORBIDDEN' }, 403);

  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return json({ ok: false, error: 'BAD_REQUEST' }, 413);
  let fd: FormData;
  try {
    fd = await req.formData();
  } catch {
    return json({ ok: false, error: 'BAD_REQUEST' }, 400);
  }
  const qrText = fd.get('qrText');
  const file = fd.get('file');
  const mobile = fd.get('mobile');
  const hasText = typeof qrText === 'string' && qrText.trim() !== '';
  const hasFile = typeof file === 'object' && file !== null && file.size > 0;
  if (!hasText && !hasFile) return json({ ok: false, error: 'BAD_REQUEST' }, 400);
  if (hasFile && file.size > AADHAAR_UPLOAD_MAX_BYTES) return json({ ok: false, source: 'UPLOAD', reason: 'TOO_LARGE' });

  try {
    const result = await scanAadhaar({
      qrText: hasText ? qrText : null,
      file: hasFile ? { bytes: new Uint8Array(await file.arrayBuffer()), type: file.type } : null,
      mobile: typeof mobile === 'string' && mobile.trim() !== '' ? mobile : null,
    });
    return json(result);
  } catch (e) {
    // D2: name + reference only — never the message (it could quote QR data).
    const ref = randomBytes(4).toString('hex').toUpperCase();
    console.error('[aadhaar.decode] unexpected error', { name: e instanceof Error ? e.name : typeof e, ref });
    return json({ ok: false, error: 'UNEXPECTED', ref }, 500);
  }
}
