import { NextResponse, type NextRequest } from 'next/server';
import { buildCsp, isSecureMode, newNonce, responseSecurityHeaders } from './server/security-headers';

/**
 * D10: a fresh CSP nonce per request (Next reads it from the request's CSP header and puts it on its own scripts;
 * every page is dynamically rendered because the root layout reads cookies), plus HSTS in https mode.
 * Static headers (frame, sniffing, referrer, permissions) live in next.config.ts.
 */
export function proxy(request: NextRequest) {
  const secure = isSecureMode();
  const csp = buildCsp({ nonce: newNonce(), dev: process.env.NODE_ENV === 'development', secure });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [k, v] of Object.entries(responseSecurityHeaders({ csp, secure }))) response.headers.set(k, v);
  return response;
}

export const config = {
  matcher: [
    {
      // Not the large-upload route handlers: the proxy would buffer their bodies and cut them at its 10 MB limit.
      // They check the session, permission and same-origin themselves and cap the body while reading it
      // (documents 10 MiB, Aadhaar QR 9.5 MB, import 20 MB, payout proof 10 MB — D-6). Their JSON responses keep
      // next.config's static headers; the payout proof view (same prefix) sends its own sandboxing CSP. The proof prefix
      // ends at a path boundary, so a future page such as /accounts/payouts/proofs still gets the proxy's headers.
      // Stage 4: the custody photo upload (10 MB, track A) and the insurance policy file upload (10 MB, track D), with the
      // same path boundary. Stage 3b (H): the payment proof upload (10 MB), same path boundary. Final review P-M1: the
      // purchase consent upload and the part-release photo upload (10 MiB + 256 KiB each), same path boundary. Stage 5: the
      // lender receipt upload, same path boundary.
      source: '/((?!_next/static|_next/image|favicon.ico|brand/|api/documents/upload|api/aadhaar/decode|admin/import/upload|accounts/payouts/proof(?:/|$)|custody/photos(?:/|$)|custody/insurance/upload(?:/|$)|payments/proof(?:/|$)|purchases/[^/]+/consent(?:/|$)|loans/[^/]+/part-release/photo(?:/|$)|takeovers/receipts(?:/|$)|funding/files(?:/|$)|accounts/files(?:/|$)|hr/files(?:/|$)).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
