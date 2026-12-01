import { describe, expect, it } from 'vitest';
import { buildCsp, deviceCookieName, isSecureMode, newNonce, responseSecurityHeaders, sessionCookieName } from './security-headers';

const directives = (csp: string) => Object.fromEntries(csp.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
  const [k, ...v] = d.split(/\s+/);
  return [k!, v];
}));

describe('buildCsp', () => {
  it('allows scripts only with the nonce (no unsafe-inline, no unsafe-eval in production)', () => {
    const d = directives(buildCsp({ nonce: 'abc123', dev: false, secure: true }));
    expect(d['script-src']).toEqual(expect.arrayContaining(["'self'", "'nonce-abc123'", "'strict-dynamic'"]));
    expect(d['script-src']).not.toContain("'unsafe-inline'");
    expect(d['script-src']).not.toContain("'unsafe-eval'");
    expect(d['object-src']).toEqual(["'none'"]);
    expect(d['frame-ancestors']).toEqual(["'none'"]);
    expect(d['base-uri']).toEqual(["'self'"]);
    expect(d['form-action']).toEqual(["'self'"]);
    expect(d['default-src']).toEqual(["'self'"]);
    expect(d['upgrade-insecure-requests']).toEqual([]);
  });

  it('3a (integration): the template preview shows its generated PDF in a frame from a blob URL; nothing else may be framed', () => {
    const d = directives(buildCsp({ nonce: 'n', dev: false, secure: true }));
    expect(d['frame-src']).toEqual(["'self'", 'blob:']);
    expect(d['connect-src']).toEqual(["'self'", 'blob:']);
  });

  it('dev adds unsafe-eval (React dev tools need it); plain-http mode does not upgrade requests', () => {
    const d = directives(buildCsp({ nonce: 'n', dev: true, secure: false }));
    expect(d['script-src']).toContain("'unsafe-eval'");
    expect(d['upgrade-insecure-requests']).toBeUndefined();
  });

  it('newNonce is random base64', () => {
    const a = newNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(a).not.toBe(newNonce());
  });
});

describe('responseSecurityHeaders', () => {
  it('sends HSTS only in secure (https) mode', () => {
    expect(responseSecurityHeaders({ csp: 'x', secure: true })['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains');
    expect(responseSecurityHeaders({ csp: 'x', secure: false })).not.toHaveProperty('Strict-Transport-Security');
    expect(responseSecurityHeaders({ csp: 'x', secure: false })['Content-Security-Policy']).toBe('x');
  });
});

describe('secure mode and the session cookie name', () => {
  it('is on in production unless SESSION_COOKIE_SECURE=false, and on whenever it is true', () => {
    expect(isSecureMode({ NODE_ENV: 'production' })).toBe(true);
    expect(isSecureMode({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: 'false' })).toBe(false);
    expect(isSecureMode({ NODE_ENV: 'development' })).toBe(false);
    expect(isSecureMode({ NODE_ENV: 'development', SESSION_COOKIE_SECURE: 'true' })).toBe(true);
  });

  it('uses the __Host- prefix in secure mode (Secure, Path=/, no Domain) and a plain name for local http', () => {
    expect(sessionCookieName(true)).toBe('__Host-mmgc_session');
    expect(sessionCookieName(false)).toBe('mmgc_session');
    // Stage 4: the device id cookie follows the same rule.
    expect(deviceCookieName(true)).toBe('__Host-mmgc_device');
    expect(deviceCookieName(false)).toBe('mmgc_device');
  });
});
