/**
 * D10 response hardening. Pure helpers (no 'server-only') so the proxy and unit tests share them.
 *
 * Scripts run only with the per-request nonce ('strict-dynamic' lets Next's nonce'd bootstrap load its chunks).
 * Styles keep 'unsafe-inline': React renders style attributes and next/font inlines @font-face; inline styles cannot
 * run code. 'wasm-unsafe-eval' allows WebAssembly only (barcode / image decoders), never JS eval.
 */

/** Same rule as the session cookie: https unless SESSION_COOKIE_SECURE=false (only for local http dev and E2E). */
export function isSecureMode(env: Record<string, string | undefined> = process.env): boolean {
  return env.SESSION_COOKIE_SECURE === 'true' || (env.NODE_ENV === 'production' && env.SESSION_COOKIE_SECURE !== 'false');
}

/** `__Host-` makes the browser insist on Secure, Path=/ and no Domain, so a sibling subdomain cannot plant or read it. */
export function sessionCookieName(secure: boolean): string {
  return secure ? '__Host-mmgc_session' : 'mmgc_session';
}

/**
 * Stage 4: the server-made device id cookie (set at sign-in, httpOnly, 400 days). `__Host-` over https like the session
 * cookie; plain `mmgc_device` only when SESSION_COOKIE_SECURE=false (local http, E2E).
 */
export function deviceCookieName(secure: boolean): string {
  return secure ? '__Host-mmgc_device' : 'mmgc_device';
}

export const CSP_REPORT_PATH = '/api/csp-report';

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export function buildCsp(o: { nonce: string; dev: boolean; secure: boolean }): string {
  const d: string[] = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${o.nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${o.dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // blob: — the PDF a page makes itself (Stage 3a template preview: shown in a frame, readable by the page).
    "connect-src 'self' blob:",
    "frame-src 'self' blob:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // Violations are posted to our own endpoint, which logs a redacted summary (src/app/api/csp-report).
    `report-uri ${CSP_REPORT_PATH}`,
    'report-to csp',
  ];
  if (o.secure) d.push('upgrade-insecure-requests');
  return d.join('; ');
}

export const HSTS = 'max-age=63072000; includeSubDomains';

export function responseSecurityHeaders(o: { csp: string; secure: boolean }): Record<string, string> {
  return {
    'Content-Security-Policy': o.csp,
    'Reporting-Endpoints': `csp="${CSP_REPORT_PATH}"`,
    ...(o.secure ? { 'Strict-Transport-Security': HSTS } : {}),
  };
}
