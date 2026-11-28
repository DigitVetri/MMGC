import { describe, expect, it, vi } from 'vitest';
import { proxyHopsWarning, runStartupChecks } from './startup-checks';

describe('proxyHopsWarning (I2)', () => {
  it('warns in https mode when no proxy hop is trusted (then every request shares the unknown-IP bucket)', () => {
    expect(proxyHopsWarning({ NODE_ENV: 'production' })).toMatch(/TRUSTED_PROXY_HOPS/);
    expect(proxyHopsWarning({ NODE_ENV: 'production', TRUSTED_PROXY_HOPS: '0' })).toMatch(/TRUSTED_PROXY_HOPS/);
    expect(proxyHopsWarning({ NODE_ENV: 'production', TRUSTED_PROXY_HOPS: '1' })).toBeNull();
    expect(proxyHopsWarning({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: 'false' })).toBeNull(); // local http / E2E
  });
});

describe('runStartupChecks (I3)', () => {
  const base = { env: { NODE_ENV: 'production', TRUSTED_PROXY_HOPS: '1' } as Record<string, string | undefined> };

  it('refuses to run as a superuser or table owner in production', async () => {
    const exit = vi.fn();
    const error = vi.fn();
    await runStartupChecks({ ...base, dbRoleProblem: async () => 'Database user mmgc is a superuser.', exit, log: { error, warn: vi.fn() } });
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls[0]![0]).toMatch(/superuser/);
  });

  it('passes as the app user; skipped outside production and during next build', async () => {
    const exit = vi.fn();
    const check = vi.fn(async () => 'x');
    await runStartupChecks({ ...base, dbRoleProblem: async () => null, exit, log: { error: vi.fn(), warn: vi.fn() } });
    await runStartupChecks({ env: { NODE_ENV: 'development' }, dbRoleProblem: check, exit, log: { error: vi.fn(), warn: vi.fn() } });
    await runStartupChecks({
      env: { NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' }, dbRoleProblem: check, exit, log: { error: vi.fn(), warn: vi.fn() },
    });
    expect(exit).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it('a database that cannot be reached at start is a refusal too (the role could not be checked)', async () => {
    const exit = vi.fn();
    const error = vi.fn();
    await runStartupChecks({ ...base, dbRoleProblem: async () => { throw new Error('ECONNREFUSED 10.0.0.5'); }, exit, log: { error, warn: vi.fn() } });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain('10.0.0.5'); // name only, never the message
  });

  it('refuses https production with no trusted proxy hop (everyone would share one throttle bucket)', async () => {
    for (const hops of [undefined, '0', 'x']) {
      const exit = vi.fn();
      const error = vi.fn();
      const env = { NODE_ENV: 'production', APP_ORIGIN: 'https://erp.example.in', TRUSTED_PROXY_HOPS: hops };
      await runStartupChecks({ env, dbRoleProblem: async () => null, exit, log: { error, warn: vi.fn() } });
      expect(exit).toHaveBeenCalledWith(1);
      expect(error.mock.calls.flat().join(' ')).toMatch(/TRUSTED_PROXY_HOPS.*ALLOW_UNKNOWN_CLIENT_IP/s);
    }
  });

  it('ALLOW_UNKNOWN_CLIENT_IP=true lets it start with a loud warning; http origins only warn', async () => {
    const exit = vi.fn();
    const warn = vi.fn();
    await runStartupChecks({
      env: { NODE_ENV: 'production', APP_ORIGIN: 'https://erp.example.in', ALLOW_UNKNOWN_CLIENT_IP: 'true' },
      dbRoleProblem: async () => null, exit, log: { error: vi.fn(), warn },
    });
    await runStartupChecks({ env: { NODE_ENV: 'production', APP_ORIGIN: 'http://localhost:3200' }, dbRoleProblem: async () => null, exit, log: { error: vi.fn(), warn } });
    expect(exit).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).toMatch(/TRUSTED_PROXY_HOPS/);
  });

  it('E2E / local http production (SESSION_COOKIE_SECURE=false, http origin) starts normally', async () => {
    const exit = vi.fn();
    await runStartupChecks({
      env: { NODE_ENV: 'production', APP_ORIGIN: 'http://localhost:3226', SESSION_COOKIE_SECURE: 'false' },
      dbRoleProblem: async () => null, exit, log: { error: vi.fn(), warn: vi.fn() },
    });
    expect(exit).not.toHaveBeenCalled();
  });
});
