// Owner: T1. POST /api/aadhaar/decode — reads an Aadhaar Secure QR (camera text or an uploaded photo/PDF), verifies it
// and returns the details to the scanner component. Read-only: nothing is stored, so no idempotency key is needed
// (a repeat simply decodes again). A route handler, not a server action, because it takes a file upload and returns
// JSON to a client component; it therefore checks the Origin itself (server actions get that check from Next).
// Limits: body bytes are counted while streaming (Content-Length is not trusted), 30 decodes / minute / staff member,
// and the decoders themselves run sandboxed with a concurrency cap (@mmgc/kyc decode-sandbox).
import { randomBytes } from 'node:crypto';
import { can } from '@mmgc/platform';
import { getCurrentUser, requireUser } from '@/server/session';
import {
  AADHAAR_MOBILE_FIELD_MAX, AADHAAR_QR_TEXT_MAX, AADHAAR_UPLOAD_MAX_BYTES, type AadhaarScanResponse,
} from '@/components/aadhaar/scan-types';
import { scanAadhaar } from './scan';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** File limit + room for the multipart envelope and the other fields (still under the proxy's 10 MB). */
const MAX_BODY_BYTES = AADHAAR_UPLOAD_MAX_BYTES + 128 * 1024;
const RATE_LIMIT = { max: 30, windowMs: 60_000 };

/** Per-process sliding window per staff member (one web process per deployment). */
const recent = new Map<string, number[]>();
function rateLimited(staffId: string): boolean {
  const now = Date.now();
  const hits = (recent.get(staffId) ?? []).filter((t) => now - t < RATE_LIMIT.windowMs);
  if (hits.length >= RATE_LIMIT.max) {
    recent.set(staffId, hits);
    return true;
  }
  hits.push(now);
  recent.set(staffId, hits);
  if (recent.size > 10_000) recent.clear(); // bounded memory
  return false;
}

/** Reads the body, counting bytes as they arrive; null as soon as it exceeds `max` (the rest is not read). */
async function readBody(req: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!req.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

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

  if (rateLimited(user.staff.id)) return json({ ok: false, error: 'RATE_LIMITED' }, 429);

  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return json({ ok: false, error: 'BAD_REQUEST' }, 413);
  const body = await readBody(req, MAX_BODY_BYTES);
  if (!body) return json({ ok: false, error: 'BAD_REQUEST' }, 413);
  let fd: FormData;
  try {
    fd = await new Response(body, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData();
  } catch {
    return json({ ok: false, error: 'BAD_REQUEST' }, 400);
  }
  const qrText = fd.get('qrText');
  const file = fd.get('file');
  const mobile = fd.get('mobile');
  const hasText = typeof qrText === 'string' && qrText.trim() !== '';
  const hasFile = typeof file === 'object' && file !== null && file.size > 0;
  if (!hasText && !hasFile) return json({ ok: false, error: 'BAD_REQUEST' }, 400);
  if ((typeof qrText === 'string' && qrText.length > AADHAAR_QR_TEXT_MAX) || (typeof mobile === 'string' && mobile.length > AADHAAR_MOBILE_FIELD_MAX)) {
    return json({ ok: false, error: 'BAD_REQUEST' }, 400);
  }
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
