// N3 + N1 + I9: "Verify with Aadhaar QR" converts the photo before the action transaction, stores it after the commit,
// and only when this QR verified the customer.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.stubEnv('APP_LOOKUP_KEY', 'bG9va3VwLWtleS1mb3ItdGVzdHMtb25seS0wMDAwMDA=');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => `t:${k}` }));
const user = { staff: { id: 's1' }, actor: { staffId: 's1', roles: ['OPERATIONS'], branchId: 'b1', ip: null } };
vi.mock('@/server/session', () => ({ requireUser: async () => user }));
const pool = vi.hoisted(() => ({ fake: 'pool' }));
vi.mock('@/server/db', () => ({ getDb: () => pool, inActionTransaction: <T,>(f: () => Promise<T>) => f() }));

const log = vi.hoisted(() => ({ events: [] as string[], open: false }));
const withIdempotency = vi.hoisted(() => vi.fn());
const createActionItem = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/platform', async (orig) => ({ ...(await orig<typeof import('@mmgc/platform')>()), withIdempotency, createActionItem }));
const verifyCustomerAadhaarQr = vi.hoisted(() => vi.fn());
const prepareVerifiedQrPhoto = vi.hoisted(() => vi.fn());
const storeQrPhoto = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/kyc', async (orig) => ({ ...(await orig<typeof import('@mmgc/kyc')>()), verifyCustomerAadhaarQr, prepareVerifiedQrPhoto, storeQrPhoto }));
const s3 = vi.hoisted(() => ({ fake: 's3' }));
vi.mock('@/server/documents', () => ({ getFilesS3: async () => { log.events.push(`s3client:${log.open ? 'IN_TX' : 'outside'}`); return s3; } }));

const { confirmAadhaarQrAction, verifyAadhaarQrAction } = await import('./actions');
const { IDEMPOTENCY_FIELD } = await import('@/lib/idempotency');

const photo = { mime: 'image/jpeg', bytes: new Uint8Array([9]) };
const at = (what: string) => log.events.push(`${what}:${log.open ? 'IN_TX' : 'outside'}`);
function form(extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set('customerId', 'c1');
  fd.set('qrText', '1234567890');
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
  return fd;
}

beforeEach(() => {
  log.events = [];
  log.open = false;
  for (const f of [withIdempotency, verifyCustomerAadhaarQr, prepareVerifiedQrPhoto, storeQrPhoto]) f.mockReset();
  withIdempotency.mockImplementation(async (_db: unknown, _a: unknown, _k: string, _n: string, run: (tx: unknown) => Promise<unknown>) => {
    log.open = true;
    at('begin');
    try {
      return await run({ fake: 'tx' });
    } finally {
      at('commit');
      log.open = false;
    }
  });
  prepareVerifiedQrPhoto.mockImplementation(async () => { at('sandbox'); return photo; });
  storeQrPhoto.mockImplementation(async () => { at('s3put'); });
});

describe('Verify with Aadhaar QR (N3)', () => {
  it('verified: photo converted before the transaction, stored after the commit', async () => {
    verifyCustomerAadhaarQr.mockImplementation(async () => { at('verify'); return { status: 'VERIFIED' }; });
    const r = await verifyAadhaarQrAction({ status: 'idle' }, form());
    expect(r).toEqual({ status: 'ok', data: { status: 'VERIFIED', photoStored: true } });
    expect(log.events).toEqual(['sandbox:outside', 'begin:IN_TX', 'verify:IN_TX', 'commit:IN_TX', 's3client:outside', 's3put:outside']);
    expect(storeQrPhoto).toHaveBeenCalledWith(pool, s3, user.actor, 'c1', photo);
    expect(verifyCustomerAadhaarQr).toHaveBeenCalledWith({ fake: 'tx' }, user.actor, 'c1', '1234567890', {});
  });

  it('m-c: when storing the photo fails after the commit, the person is not told it was stored', async () => {
    verifyCustomerAadhaarQr.mockResolvedValueOnce({ status: 'VERIFIED' });
    storeQrPhoto.mockRejectedValueOnce(new Error('S3 down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await verifyAadhaarQrAction({ status: 'idle' }, form())).toEqual({ status: 'ok', data: { status: 'VERIFIED', photoStored: false } });
    } finally { spy.mockRestore(); }
  });

  it.each([
    [{ status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' }],
    [{ status: 'NEEDS_REVIEW', reason: 'POSSIBLE_DUPLICATE' }],
    [{ status: 'MISMATCH', mismatches: ['DOB'] }],
  ])('N1: %j never replaces the customer photo', async (result) => {
    verifyCustomerAadhaarQr.mockResolvedValueOnce(result);
    expect(await verifyAadhaarQrAction({ status: 'idle' }, form())).toEqual({ status: 'ok', data: result });
    expect(storeQrPhoto).not.toHaveBeenCalled();
  });

  it('Compliance confirm passes the reason and stores the photo after the commit', async () => {
    verifyCustomerAadhaarQr.mockImplementation(async () => { at('verify'); return { status: 'VERIFIED' }; });
    const r = await confirmAadhaarQrAction({ status: 'idle' }, form({ reason: 'Checked the voter ID' }));
    expect(r).toEqual({ status: 'ok', data: { status: 'VERIFIED', photoStored: true } });
    expect(verifyCustomerAadhaarQr).toHaveBeenCalledWith({ fake: 'tx' }, user.actor, 'c1', '1234567890', { confirmReason: 'Checked the voter ID' });
    expect(log.events.at(-1)).toBe('s3put:outside');
  });
});
