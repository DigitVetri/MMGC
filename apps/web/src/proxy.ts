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
      source: '/((?!_next/static|_next/image|favicon.ico|brand/).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
