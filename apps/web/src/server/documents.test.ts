import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('./session', () => ({ getCurrentUser: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => k }));
vi.mock('./request', () => ({ getRequestInfo: async () => ({ ip: null, userAgent: null }) }));

const { DOCUMENT_LINK_TTL_MS, documentFileUrl, isSameOrigin, signDocumentLink, verifyDocumentLink } = await import('./documents');

beforeAll(() => {
  process.env.APP_ENCRYPTION_KEY ??= 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=';
});

const DOC = '11111111-1111-4111-8111-111111111111';
const STAFF = '22222222-2222-4222-8222-222222222222';

describe('document file links', () => {
  it('are bound to the document and the staff member, and expire', () => {
    const now = Date.UTC(2026, 10, 28, 6, 0, 0);
    const t = signDocumentLink(DOC, STAFF, now);
    expect(verifyDocumentLink(t, DOC, STAFF, now)).toBe('OK');
    expect(verifyDocumentLink(t, DOC, STAFF, now + DOCUMENT_LINK_TTL_MS - 1000)).toBe('OK');
    expect(verifyDocumentLink(t, DOC, STAFF, now + DOCUMENT_LINK_TTL_MS + 1000)).toBe('EXPIRED');
    expect(verifyDocumentLink(t, '33333333-3333-4333-8333-333333333333', STAFF, now)).toBe('BAD');
    expect(verifyDocumentLink(t, DOC, '44444444-4444-4444-8444-444444444444', now)).toBe('BAD');
    // A forged expiry with the old signature fails.
    const [, sig] = t.split('.');
    expect(verifyDocumentLink(`9999999999.${sig}`, DOC, STAFF, now)).toBe('BAD');
    expect(verifyDocumentLink(null, DOC, STAFF, now)).toBe('BAD');
    expect(verifyDocumentLink('junk', DOC, STAFF, now)).toBe('BAD');
  });
  it('builds the file URL with the token and no personal data', () => {
    const url = documentFileUrl(DOC, STAFF, { download: true });
    expect(url).toMatch(new RegExp(`^/api/documents/${DOC}/file\\?t=\\d+\\.[A-Za-z0-9_-]{43}&download=1$`));
  });
});

describe('isSameOrigin', () => {
  it('accepts only a matching Origin header', () => {
    const req = (origin: string | null) => new Request('http://localhost:3200/api/documents/upload', {
      method: 'POST', headers: origin ? { origin } : {},
    });
    expect(isSameOrigin(req('http://localhost:3200'))).toBe(true);
    expect(isSameOrigin(req('https://evil.example'))).toBe(false);
    expect(isSameOrigin(req(null))).toBe(false);
  });
});
