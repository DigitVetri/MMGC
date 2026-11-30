// N3: a registration holds the CID counter and the company-wide audit-chain lock until it commits, so the QR photo is
// converted (decode sandbox) before the action transaction opens and stored (S3) only after it committed.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.stubEnv('APP_LOOKUP_KEY', 'bG9va3VwLWtleS1mb3ItdGVzdHMtb25seS0wMDAwMDA=');
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => `t:${k}` }));
const user = { staff: { id: 's1' }, actor: { staffId: 's1', roles: ['OPERATIONS'], branchId: 'b1', ip: null } };
vi.mock('@/server/session', () => ({ requireUser: async () => user }));
const pool = vi.hoisted(() => ({ fake: 'pool' }));
vi.mock('@/server/db', () => ({ getDb: () => pool, inActionTransaction: <T,>(f: () => Promise<T>) => f() }));

/** What happened, in order, and whether the action transaction was open at that moment. */
const log = vi.hoisted(() => ({ events: [] as string[], open: false }));
const withIdempotency = vi.hoisted(() => vi.fn());
const createActionItem = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/platform', async (orig) => ({ ...(await orig<typeof import('@mmgc/platform')>()), withIdempotency, createActionItem }));
const registerCustomer = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/customers', async (orig) => ({ ...(await orig<typeof import('@mmgc/customers')>()), registerCustomer }));
const prepareQrPhoto = vi.hoisted(() => vi.fn());
const storeQrPhoto = vi.hoisted(() => vi.fn());
vi.mock('@mmgc/kyc', async (orig) => ({ ...(await orig<typeof import('@mmgc/kyc')>()), prepareQrPhoto, storeQrPhoto }));
const s3 = vi.hoisted(() => ({ fake: 's3' }));
const getFilesS3 = vi.hoisted(() => vi.fn());
vi.mock('@/server/documents', () => ({ getFilesS3 }));
vi.mock('./qr', () => ({ readQr: () => ({ ok: true, decoded: { photoJp2: new Uint8Array([1]) }, summary: {} }), mobileMatch: () => 'MATCH' }));
vi.mock('./register-input', () => ({
  buildRegisterInput: () => ({ fullName: 'Test Synthetic Person', aadhaarQr: { status: 'VERIFIED' } }),
  verifiedQrForPhoto: (_i: unknown, read: { decoded: unknown }) => read.decoded,
  toDuplicateNotice: () => [],
}));

const { registerCustomerAction } = await import('./actions');
const { IDEMPOTENCY_FIELD } = await import('@/lib/idempotency');

const photo = { mime: 'image/jpeg', bytes: new Uint8Array([9]) };
const at = (what: string) => log.events.push(`${what}:${log.open ? 'IN_TX' : 'outside'}`);
function form() {
  const fd = new FormData();
  fd.set('payload', '{}');
  fd.set('qrText', '1234567890');
  fd.set(IDEMPOTENCY_FIELD, '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a11');
  return fd;
}

beforeEach(() => {
  log.events = [];
  log.open = false;
  for (const f of [withIdempotency, createActionItem, registerCustomer, prepareQrPhoto, storeQrPhoto, getFilesS3]) f.mockReset();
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
  prepareQrPhoto.mockImplementation(async () => { at('sandbox'); return photo; });
  registerCustomer.mockImplementation(async () => { at('register'); return { customerId: 'c1', cid: 'CID0001' }; });
  getFilesS3.mockImplementation(async () => { at('s3client'); return s3; });
  storeQrPhoto.mockImplementation(async () => { at('s3put'); });
});

describe('registration with a verified QR (N3)', () => {
  it('converts the photo before the transaction and stores it after the commit: no sandbox or S3 call while it is open', async () => {
    const r = await registerCustomerAction({ status: 'idle' }, form());
    expect(r).toEqual({ status: 'ok', data: { customerId: 'c1', cid: 'CID0001' } });
    expect(log.events).toEqual(['sandbox:outside', 'begin:IN_TX', 'register:IN_TX', 'commit:IN_TX', 's3client:outside', 's3put:outside']);
    expect(storeQrPhoto).toHaveBeenCalledWith(pool, s3, user.actor, 'c1', photo);
  });

  it('m1: S3 unreachable after the commit never fails the registration; it is logged and the person is asked to upload the photo', async () => {
    getFilesS3.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1'), { name: 'S3Unreachable' }));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await registerCustomerAction({ status: 'idle' }, form());
      expect(r).toEqual({ status: 'ok', data: { customerId: 'c1', cid: 'CID0001' } });
      expect(spy.mock.calls[0]![1]).toEqual({ task: 'customers.qrPhoto', name: 'S3Unreachable', ref: expect.any(String) });
    } finally { spy.mockRestore(); }
    expect(storeQrPhoto).not.toHaveBeenCalled();
    expect(createActionItem).toHaveBeenCalledWith(pool, expect.objectContaining({
      kind: 'customers.qrPhotoNotStored', assigneeStaffId: 's1', entityId: 'c1', params: { ref: expect.any(String) },
    }));
  });

  it('a registration that fails stores no photo', async () => {
    registerCustomer.mockRejectedValueOnce(new Error('boom'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await registerCustomerAction({ status: 'idle' }, form())).status).toBe('error');
    } finally { spy.mockRestore(); }
    expect(storeQrPhoto).not.toHaveBeenCalled();
  });
});
