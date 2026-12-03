import { describe, expect, it } from 'vitest';
import { config } from './proxy';

// The proxy (CSP nonce + security headers) buffers request bodies up to Next's 10 MB proxy limit, which would cut
// the large uploads short. Those three route handlers read and cap their own bodies, so the proxy skips them.
const matches = (path: string) => config.matcher.some((m) => new RegExp(`^${m.source}$`).test(path));

describe('proxy matcher', () => {
  it('runs on pages, actions and other API routes', () => {
    for (const p of ['/', '/customers', '/customers/CID0187', '/admin/import', '/admin/import/abc', '/api/documents/abc/file', '/api/health', '/search',
      '/accounts/payouts', '/accounts/ledger', '/accounts/payouts/proofs', '/accounts/payouts/proof-list',
      // Stage 4 pages keep the proxy's headers; only the two upload routes skip it (path boundary).
      '/custody', '/custody/lots', '/custody/photosets', '/custody/photos-help', '/custody/insurance', '/custody/insurance/uploads',
      '/custody/lots/7c0a3c3e-0000-4000-8000-000000000001/photos/7c0a3c3e-0000-4000-8000-000000000002/1', '/field',
      // Stage 3b: the payments pages keep the headers (/payments/proofs is not the upload route).
      '/payments', '/payments/7c0a3c3e-0000-4000-8000-000000000001', '/payments/proofs',
      // Stage 5: the takeover pages (and a receipt file GET) keep the headers; only the receipt upload skips the proxy.
      '/takeovers', '/takeovers/new', '/takeovers/receiptsx', '/takeovers/7c0a3c3e-0000-4000-8000-000000000001/receipt/7c0a3c3e-0000-4000-8000-000000000002']) { // security m10: a path boundary
      expect(matches(p), p).toBe(true);
    }
  });
  it('skips static files and the large-upload route handlers (documents 10 MB, Aadhaar QR 9.5 MB, import 20 MB)', () => {
    // D-6 (3a): the payout proof upload (10 MB + form overhead) — its proof view under the same path sends its own
    // sandboxing CSP (no inline content to nonce).
    for (const p of ['/_next/static/x.js', '/favicon.ico', '/api/documents/upload', '/api/aadhaar/decode', '/admin/import/upload',
      '/accounts/payouts/proof', '/accounts/payouts/proof/7c0a3c3e-0000-4000-8000-000000000001', '/accounts/payouts/proof/lot',
      '/custody/photos', '/custody/photos/x', '/custody/insurance/upload',
      // Stage 3b (H): the payment proof upload (10 MB).
      '/payments/proof',
      // Stage 5 (contracts): the lender receipt upload.
      '/takeovers/receipts', '/takeovers/receipts/x']) {
      expect(matches(p), p).toBe(false);
    }
  });
});
