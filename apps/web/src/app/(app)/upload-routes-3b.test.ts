// Stage 3b process review I-10: the three 3b upload routes — the payment proof (payments/proof), the signed consent form
// photo (purchases/[id]/consent) and the part-release reference photo (loans/[id]/part-release/photo). Each: same-origin
// (403), the real session + permission check (authenticateRoute: 401 signed out, 403 without the permission), multipart
// only (415), the body cap both declared and counted while read (413), the service's type sniffing (400), the form's
// idempotency key (a replay returns the first result, the same key with other values is refused), and an unexpected
// failure shown as a 500 whose message carries the reference that was logged. Consent: the stored object is discarded
// when the transaction fails.
//
// The services are stand-ins (vi.fn) except where a test hands the call to the real one (the sniffing). withIdempotency
// is an in-memory stand-in with the platform's rules (the real one is tested in @mmgc/platform against the database);
// idempotencyPayloadHash is the real one, so the route's own fingerprint of the form is what is compared.
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Permission } from '@mmgc/platform';

// The route fingerprints the form with the real idempotencyPayloadHash (a keyed hash): a test-only lookup key, as the
// other route tests set it (action.test.ts), so the suite never depends on a local .env.
vi.stubEnv('APP_LOOKUP_KEY', 'bG9va3VwLWtleS1mb3ItdGVzdHMtb25seS0wMDAwMDA=');
vi.stubEnv('APP_ENCRYPTION_KEY', 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=');

vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', async () => {
  const { createTranslator } = await import('next-intl');
  const { messages } = await import('@/i18n/messages');
  return {
    getTranslations: async (arg: string | { namespace: string }) =>
      createTranslator({ locale: 'en', messages, namespace: (typeof arg === 'string' ? arg : arg.namespace) as never }),
  };
});
const h = vi.hoisted(() => ({
  db: { db: true },
  s3: { send: null as unknown as Mock },
  user: null as unknown,
  getCurrentUser: null as unknown as Mock,
  idem: new Map<string, { action: string; hash: string | null; result: unknown }>(),
  seq: 0,
}));
vi.mock('@/server/session', () => ({ getCurrentUser: (h.getCurrentUser = vi.fn(async () => h.user)) }));
vi.mock('@/server/request', () => ({ getRequestInfo: async () => ({ ip: '10.0.0.9', userAgent: null }) }));
vi.mock('@/server/db', () => ({ getDb: () => h.db }));
vi.mock('@/server/documents', async (orig) => ({ ...(await orig<typeof import('@/server/documents')>()), getFilesS3: async () => h.s3 }));
vi.mock('@mmgc/platform', async (orig) => {
  const p = await orig<typeof import('@mmgc/platform')>();
  return {
    ...p,
    // The platform's rules, in memory: one result per (staff, key); a repeat returns the stored (JSON) result without
    // running again; the same key for another action or with a different payload hash is refused (ConflictError).
    withIdempotency: async (_db: unknown, actor: { staffId: string }, key: string, action: string, fn: (tx: unknown) => Promise<unknown>, opts: { payloadHash?: string } = {}) => {
      if (!p.isIdempotencyKey(key)) throw new p.ValidationError('The form could not be read. Reload the page and try again.');
      const id = `${actor.staffId}:${key}`;
      const hash = opts.payloadHash ?? null;
      const row = h.idem.get(id);
      if (row) {
        if (row.action !== action || (row.hash !== null && hash !== null && row.hash !== hash)) {
          throw new p.ConflictError('This form was already submitted with different values. Reload and try again.');
        }
        return row.result;
      }
      const result = await fn({ tx: true });
      h.idem.set(id, { action, hash, result: JSON.parse(JSON.stringify(result)) });
      return result;
    },
  };
});
const svc = vi.hoisted(() => ({
  uploadPaymentProof: vi.fn(),
  uploadConsentPhoto: vi.fn(),
  recordConsent: vi.fn(),
  discardUncommittedProof: vi.fn(),
  uploadPartReleasePhoto: vi.fn(),
}));
vi.mock('@mmgc/lending', async (orig) => ({ ...(await orig<typeof import('@mmgc/lending')>()), ...svc }));

const actual = await vi.importActual<typeof import('@mmgc/lending')>('@mmgc/lending');
const { ConflictError } = await import('@mmgc/platform');
const paymentProofPOST = (await import('./payments/proof/route')).POST;
const consentPOST = (await import('./purchases/[id]/consent/route')).POST;
const partReleasePhotoPOST = (await import('./loans/[id]/part-release/photo/route')).POST;

const ORIGIN = 'https://mmgc.example';
const LOAN = '11111111-1111-4111-8111-111111111111';
const PURCHASE = '22222222-2222-4222-8222-222222222222';
const REQUEST = '33333333-3333-4333-8333-333333333333';
const KEY = 'k'.repeat(20);
const STORED_KEY = `vault/customers/c/purchase-consents/${PURCHASE}/d.jpg`;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const NOT_AN_IMAGE = new Uint8Array(Buffer.from('this is not a picture at all'));

function session(roles: string[]) {
  return {
    sessionId: 'sess', deviceId: null, roles, mfaVerified: true, mfaRequired: false,
    staff: { id: '44444444-4444-4444-8444-444444444444', branchId: '55555555-5555-4555-8555-555555555555', totpEnabled: false, pinIsStarter: false },
  };
}

interface Spec {
  name: string;
  permission: Permission;
  path: string;
  post: (req: Request) => Promise<Response>;
  fields: Record<string, string>;
  /** One field changed: the same key with this payload must be refused. */
  changed: Record<string, string>;
  service: Mock;
  /** The real service, for the sniffing test. */
  real: unknown;
  /** The JSON body of a success, from the stand-in's n-th result. */
  ok: (n: number) => Record<string, unknown>;
  cap: number;
}

const specs: Spec[] = [
  {
    name: 'payment proof (payments/proof)', permission: 'payments.post', path: '/payments/proof',
    post: (req) => paymentProofPOST(req),
    fields: { loanId: LOAN }, changed: { loanId: '66666666-6666-4666-8666-666666666666' },
    service: svc.uploadPaymentProof, real: actual.uploadPaymentProof, ok: (n) => ({ ok: true, documentId: `doc-${n}` }), cap: actual.PAYMENT_PROOF_MAX + 256 * 1024,
  },
  {
    name: 'signed consent photo (purchases/[id]/consent)', permission: 'purchase.request', path: `/purchases/${PURCHASE}/consent`,
    post: (req) => consentPOST(req, { params: Promise.resolve({ id: PURCHASE }) }),
    fields: { expectedVersion: '1' }, changed: { expectedVersion: '2' },
    service: svc.uploadConsentPhoto, real: actual.uploadConsentPhoto, ok: (n) => ({ ok: true, documentId: `doc-${n}` }), cap: actual.CONSENT_PHOTO_MAX_BYTES + 256 * 1024,
  },
  {
    name: 'part-release photo (loans/[id]/part-release/photo)', permission: 'partRelease.request', path: `/loans/${LOAN}/part-release/photo`,
    post: (req) => partReleasePhotoPOST(req),
    fields: { requestId: REQUEST }, changed: { requestId: '77777777-7777-4777-8777-777777777777' },
    service: svc.uploadPartReleasePhoto, real: actual.uploadPartReleasePhoto, ok: (n) => ({ ok: true, key: `key-${n}` }), cap: actual.PART_RELEASE_PHOTO_MAX_BYTES + 256 * 1024,
  },
];

function multipart(path: string, fields: Record<string, string>, opts: { bytes?: Uint8Array; headers?: Record<string, string> } = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  fd.set('file', new File([(opts.bytes ?? JPEG) as Uint8Array<ArrayBuffer>], 'photo.jpg', { type: 'image/jpeg' }));
  return new Request(`http://10.0.0.5:3200${path}`, { method: 'POST', body: fd, headers: opts.headers ?? { origin: ORIGIN } });
}
const send = (s: Spec, extra: Record<string, string> = {}, opts: Parameters<typeof multipart>[2] = {}) =>
  s.post(multipart(s.path, { ...s.fields, idempotencyKey: KEY, ...extra }, opts));

beforeEach(() => {
  process.env.APP_ORIGIN = ORIGIN;
  process.env.S3_BUCKET_FILES ??= 'test-files';
  h.user = session(['OPERATIONS']);
  h.idem.clear();
  h.seq = 0;
  h.s3 = { send: vi.fn(async () => ({})) };
  h.getCurrentUser.mockClear();
  for (const f of Object.values(svc)) f.mockReset();
  svc.uploadPaymentProof.mockImplementation(async () => ({ documentId: `doc-${++h.seq}` }));
  svc.uploadConsentPhoto.mockImplementation(async (_tx: unknown, _s3: unknown, _a: unknown, _i: unknown, hooks: { onStored?: (k: string) => void } = {}) => {
    hooks.onStored?.(STORED_KEY);
    return { documentId: `doc-${++h.seq}` };
  });
  svc.recordConsent.mockResolvedValue(undefined);
  svc.discardUncommittedProof.mockResolvedValue(undefined);
  svc.uploadPartReleasePhoto.mockImplementation(async () => ({ key: `key-${++h.seq}` }));
});

describe.each(specs)('$name', (s) => {
  it('a same-origin multipart upload by a signed-in user with the permission reaches the service', async () => {
    const res = await send(s);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(s.ok(1));
    expect(s.service).toHaveBeenCalledTimes(1);
    const [tx, s3, actor] = s.service.mock.calls[0]!;
    expect(tx).toEqual({ tx: true });
    expect(s3).toBe(h.s3);
    expect(actor).toMatchObject({ staffId: '44444444-4444-4444-8444-444444444444', roles: ['OPERATIONS'], ip: '10.0.0.9' });
  });

  it('refuses another origin and a missing one (403) before the session is read', async () => {
    expect((await send(s, {}, { headers: { origin: 'https://evil.example', host: '10.0.0.5:3200' } })).status).toBe(403);
    expect((await send(s, {}, { headers: { host: '10.0.0.5:3200' } })).status).toBe(403);
    expect(h.getCurrentUser).not.toHaveBeenCalled();
    expect(s.service).not.toHaveBeenCalled();
  });

  it('refuses a signed-out request (401) and a user without the permission (403)', async () => {
    h.user = null;
    const out = await send(s);
    expect(out.status).toBe(401);
    expect(await out.json()).toMatchObject({ ok: false });
    h.user = session(['MD']); // MD has none of payments.post, purchase.request, partRelease.request
    const denied = await send(s);
    expect(denied.status).toBe(403);
    expect(s.service).not.toHaveBeenCalled();
  });

  it('refuses a body that is not multipart/form-data (415)', async () => {
    const res = await s.post(new Request(`http://10.0.0.5:3200${s.path}`, { method: 'POST', body: '{}', headers: { origin: ORIGIN, 'content-type': 'application/json' } }));
    expect(res.status).toBe(415);
    expect(s.service).not.toHaveBeenCalled();
  });

  it('refuses a declared Content-Length over the cap without reading the body (413)', async () => {
    let pulled = false;
    const body = new ReadableStream({ pull() { pulled = true; } }, { highWaterMark: 0 });
    const res = await s.post(new Request(`http://10.0.0.5:3200${s.path}`, {
      method: 'POST', body, duplex: 'half', headers: { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(s.cap + 1) },
    } as RequestInit));
    expect(res.status).toBe(413);
    expect(pulled).toBe(false);
    expect(s.service).not.toHaveBeenCalled();
  });

  it('stops reading a streamed body with no Content-Length once it passes the cap (413)', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull(c) { sent += chunk.byteLength; c.enqueue(chunk); }, cancel() { cancelled = true; } });
    const res = await s.post(new Request(`http://10.0.0.5:3200${s.path}`, {
      method: 'POST', body, duplex: 'half', headers: { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x' },
    } as RequestInit));
    expect(res.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(s.cap + 3 * chunk.byteLength);
    expect(s.service).not.toHaveBeenCalled();
  });

  it('refuses a file whose bytes are not an image (the real service sniffs the magic bytes: 400), nothing stored', async () => {
    s.service.mockImplementationOnce(s.real as never);
    const res = await send(s, {}, { bytes: NOT_AN_IMAGE });
    expect(res.status).toBe(400);
    expect((await res.json()).message).toMatch(/JPEG|photo/);
    expect(h.s3.send).not.toHaveBeenCalled();
  });

  it('a replay with the same key returns the first result without running the upload again', async () => {
    const first = await send(s);
    const again = await send(s);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
    expect(s.service).toHaveBeenCalledTimes(1);
  });

  it('the same key with different form values is refused (409), not run and not answered with the first result', async () => {
    expect((await send(s)).status).toBe(200);
    const other = await send(s, s.changed);
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({ ok: false });
    // A different file under the same key is a different payload too.
    expect((await send(s, {}, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9, 9, 9]) })).status).toBe(409);
    expect(s.service).toHaveBeenCalledTimes(1);
  });

  it('an unexpected failure is a 500 whose message carries the reference that was logged, never the error itself', async () => {
    s.service.mockRejectedValueOnce(new Error('connection to 10.1.2.3 lost: secret detail'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await send(s);
      expect(res.status).toBe(500);
      const { message } = (await res.json()) as { message: string };
      const ref = (log.mock.calls[0]![1] as { ref: string }).ref;
      expect(ref).toMatch(/^[0-9A-F]{8}$/);
      expect(message).toContain(`reference ${ref}`);
      expect(message).not.toContain('secret detail');
    } finally {
      log.mockRestore();
    }
  });
});

describe('signed consent photo: the stored object and the transaction', () => {
  const consent = specs[1]!;

  it('uploads and records the consent in the one keyed transaction; nothing is discarded on success', async () => {
    expect((await send(consent)).status).toBe(200);
    expect(svc.recordConsent).toHaveBeenCalledWith({ tx: true }, expect.anything(), { purchaseId: PURCHASE, documentId: 'doc-1', expectedVersion: 1 });
    expect(svc.discardUncommittedProof).not.toHaveBeenCalled();
  });

  it('discards the stored object when the transaction fails after the upload (a refusal: 409)', async () => {
    svc.recordConsent.mockRejectedValueOnce(new ConflictError('This purchase was changed by someone else.'));
    const res = await send(consent);
    expect(res.status).toBe(409);
    expect(svc.discardUncommittedProof).toHaveBeenCalledTimes(1);
    expect(svc.discardUncommittedProof).toHaveBeenCalledWith(h.db, h.s3, STORED_KEY);
  });

  it('discards the stored object on an unexpected failure too (500 with the reference)', async () => {
    svc.recordConsent.mockRejectedValueOnce(new Error('deadlock'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await send(consent);
      expect(res.status).toBe(500);
      expect(svc.discardUncommittedProof).toHaveBeenCalledWith(h.db, h.s3, STORED_KEY);
    } finally {
      log.mockRestore();
    }
  });

  it('nothing to discard when the upload was refused before anything was stored', async () => {
    svc.uploadConsentPhoto.mockImplementationOnce(actual.uploadConsentPhoto as never);
    expect((await send(consent, {}, { bytes: NOT_AN_IMAGE })).status).toBe(400);
    expect(svc.discardUncommittedProof).not.toHaveBeenCalled();
  });
});
