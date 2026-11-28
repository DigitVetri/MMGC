import { describe, expect, it } from 'vitest';
import { cspReportLimiter, summariseCspReport } from './csp-report';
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

describe('cspReportLimiter', () => {
  it('lets a burst through, then drops until the minute rolls over', () => {
    const allow = cspReportLimiter(3, 60_000);
    expect([allow(0), allow(1), allow(2), allow(3)]).toEqual([true, true, true, false]);
    expect(allow(60_001)).toBe(true);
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
