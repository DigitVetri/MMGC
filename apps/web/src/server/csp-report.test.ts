import { describe, expect, it } from 'vitest';
import { cspReportLimiter, readCapped, summariseCspReport } from './csp-report';
import { buildCsp, responseSecurityHeaders } from './security-headers';

describe('summariseCspReport', () => {
  it('reads the legacy report-uri format and keeps only directive, blocked origin/keyword, page path and disposition', () => {
    const body = {
      'csp-report': {
        'document-uri': 'https://app.example/customers?phone=9876543210',
        'violated-directive': 'script-src-elem',
        'effective-directive': 'script-src-elem',
        'blocked-uri': 'https://evil.example/x.js?aadhaar=234567890124',
        disposition: 'enforce',
        'script-sample': 'alert(9876543210)',
      },
    };
    expect(summariseCspReport(body)).toEqual([
      { directive: 'script-src-elem', blocked: 'https://evil.example', page: '/customers', disposition: 'enforce' },
    ]);
  });

  it('reads the Reporting API format and keyword sources', () => {
    const body = [
      { type: 'csp-violation', body: { documentURL: 'https://app.example/', effectiveDirective: 'script-src', blockedURL: 'inline', disposition: 'enforce' } },
      { type: 'deprecation', body: {} },
    ];
    expect(summariseCspReport(body)).toEqual([{ directive: 'script-src', blocked: 'inline', page: '/', disposition: 'enforce' }]);
  });

  it('ignores junk', () => {
    expect(summariseCspReport('nope')).toEqual([]);
    expect(summariseCspReport({ 'csp-report': 'x' })).toEqual([]);
    expect(summariseCspReport(null)).toEqual([]);
  });
});

describe('cspReportLimiter (per client IP)', () => {
  it('limits each IP separately, then resets when the window rolls over', () => {
    const allow = cspReportLimiter(3, 60_000, 100);
    expect([allow('a', 0), allow('a', 1), allow('a', 2), allow('a', 3)]).toEqual([true, true, true, false]);
    expect(allow('b', 3)).toBe(true); // another IP is not affected
    expect(allow('a', 60_001)).toBe(true);
  });

  it('keeps memory bounded: when too many IPs are tracked it forgets them and starts again', () => {
    const allow = cspReportLimiter(1, 60_000, 2);
    expect([allow('a', 0), allow('b', 0), allow('c', 0)]).toEqual([true, true, true]);
    expect(allow('a', 1)).toBe(true); // forgotten when the map was reset
  });
});

const streamOf = (chunks: string[]) => new ReadableStream<Uint8Array>({
  start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); },
});

describe('readCapped', () => {
  it('reads the body up to the cap without trusting Content-Length', async () => {
    expect(await readCapped(streamOf(['{"a":', '1}']), 100)).toBe('{"a":1}');
    expect(await readCapped(streamOf(['x'.repeat(60), 'y'.repeat(60)]), 100)).toBeNull();
    expect(await readCapped(null, 100)).toBe('');
  });
});

describe('CSP reporting wiring', () => {
  it('the policy and headers point violations at /api/csp-report', () => {
    const csp = buildCsp({ nonce: 'n', dev: false, secure: true });
    expect(csp).toContain('report-uri /api/csp-report');
    expect(csp).toContain('report-to csp');
    expect(responseSecurityHeaders({ csp, secure: false })['Reporting-Endpoints']).toBe('csp="/api/csp-report"');
  });
});
