import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { login, loginAs, logout, totpCode } from './helpers';

/** Owner connection for test setup only (the server itself runs as the non-owner app user). */
async function sql<T = Record<string, unknown>>(q: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await c.connect();
  try {
    return (await c.query(q, params)).rows as T[];
  } finally {
    await c.end();
  }
}

/** A throwaway collector with PIN 482915 (the hash is copied from a seeded user with that PIN). */
async function makeCollector(name: string, mobile: string, extra = ''): Promise<void> {
  await sql(
    `INSERT INTO staff (name, mobile, pin_hash, pin_is_starter, branch_id, department ${extra ? ', lock_count, last_locked_at' : ''})
     SELECT $1, $2, pin_hash, false, branch_id, 'COLLECTION' ${extra} FROM staff WHERE mobile = $3
     ON CONFLICT (mobile) DO UPDATE SET failed_pin_attempts = 0, locked_until = NULL`,
    [name, mobile, E2E.operations.mobile],
  );
  await sql(`INSERT INTO staff_roles (staff_id, role) SELECT id, 'COLLECTION' FROM staff WHERE mobile = $1 ON CONFLICT DO NOTHING`, [mobile]);
}

async function wrongPins(page: Page, mobile: string, n: number) {
  for (let i = 0; i < n; i++) {
    await login(page, mobile, '111112');
    await expect(page.getByRole('alert').filter({ hasText: 'do not match' })).toBeVisible();
  }
}

test('pages carry a nonce CSP and run without a single CSP violation', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text()); });
  const res = await page.goto('/login');
  const csp = res!.headers()['content-security-policy']!;
  const scriptSrc = csp.split(';').find((d) => d.trim().startsWith('script-src'))!;
  expect(scriptSrc).toMatch(/'nonce-[A-Za-z0-9+/=]+'/);
  expect(scriptSrc).not.toContain("'unsafe-inline'");
  expect(scriptSrc).not.toContain("'unsafe-eval'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(res!.headers()['x-frame-options']).toBe('DENY');
  expect(res!.headers()['strict-transport-security']).toBeUndefined(); // plain-http E2E; HSTS is https-only
  expect(csp).toContain('report-uri /api/csp-report');
  expect(res!.headers()['reporting-endpoints']).toBe('csp="/api/csp-report"');
  const report = await page.request.post('/api/csp-report', {
    headers: { 'content-type': 'application/csp-report' },
    data: JSON.stringify({ 'csp-report': { 'document-uri': 'http://x/login?phone=9876543210', 'effective-directive': 'script-src', 'blocked-uri': 'inline' } }),
  });
  expect(report.status()).toBe(204);
  // A fresh nonce on every request.
  const again = (await page.request.get('/login')).headers()['content-security-policy'];
  expect(again).not.toBe(csp);
  // The passkey button renders only after hydration: React ran under the CSP.
  await expect(page.getByRole('button', { name: 'Sign in with fingerprint / Face ID' })).toBeVisible();

  await loginAs(page, E2E.md1);
  for (const path of ['/', '/admin/audit', '/account', '/admin/staff', '/admin/settings', '/customers']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
  await page.getByRole('link', { name: 'Staff' }).first().click(); // client-side navigation still works
  await page.waitForURL('**/admin/staff');
  expect(violations).toEqual([]);
});

test('a lock stops guessing and reveals nothing; the right PIN works once it ends', async ({ page }) => {
  await makeCollector('Latha Lock', '9000000091');
  await wrongPins(page, '9000000091', 6); // the 5th locks, but every answer is the same
  // C1: during the lock even the right PIN gets the same answer (the PIN is not checked at all).
  await login(page, '9000000091', '482915');
  await expect(page.getByRole('alert').filter({ hasText: 'do not match' })).toBeVisible();
  const [row] = await sql<{ lock_count: number }>(`SELECT lock_count FROM staff WHERE mobile = '9000000091'`);
  expect(row!.lock_count).toBe(1);
  // Lock over (moved into the past instead of waiting 15 minutes): the right PIN signs in.
  await sql(`UPDATE staff SET locked_until = now() - interval '1 minute' WHERE mobile = '9000000091'`);
  await login(page, '9000000091', '482915');
  await page.waitForURL((u) => u.pathname === '/');
});

test('a second lock puts an alert in IT Admin\'s My actions', async ({ page }) => {
  // Locked once before (escalation level 1); the next lock is the repeat.
  await makeCollector('Ramesh Repeat', '9000000092', ", 1, now() - interval '1 hour'");
  await wrongPins(page, '9000000092', 5);
  const [row] = await sql<{ lock_count: number; mins: number }>(
    `SELECT lock_count, round(extract(epoch FROM locked_until - now()) / 60) AS mins FROM staff WHERE mobile = '9000000092'`,
  );
  expect(row!.lock_count).toBe(2);
  expect(Number(row!.mins)).toBeGreaterThan(55); // 1 hour, not 15 minutes
  await loginAs(page, E2E.it);
  const item = page.getByRole('link', { name: /Ramesh Repeat's account keeps getting locked/ });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('href', /\/admin\/staff\?open=/);
});

test('the session token changes when 2-step is done; the old one is dead', async ({ page, browser }) => {
  await login(page, E2E.md2.mobile, E2E.md2.pin);
  await page.waitForURL('**/login/2fa');
  const before = (await page.context().cookies()).find((c) => c.name === 'mmgc_session')!;
  await page.getByLabel('6-digit code').fill(await totpCode(E2E.md2.totpSecret));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForURL((u) => u.pathname === '/');
  const after = (await page.context().cookies()).find((c) => c.name === 'mmgc_session')!;
  expect(after.value).not.toBe(before.value);
  expect(after.httpOnly).toBe(true);

  const stale = await browser.newContext();
  await stale.addCookies([{ ...before }]);
  const p2 = await stale.newPage();
  await p2.goto('/');
  await p2.waitForURL('**/login');
  await stale.close();
  await logout(page);
});

test('the audit page shows the nightly check instead of walking the chain', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await sql(`DELETE FROM system_job_runs WHERE job = 'audit.verify'`);
  await page.goto('/admin/audit');
  await expect(page.getByText('The nightly audit check has not run yet.')).toBeVisible();
  await sql(
    `INSERT INTO system_job_runs (job, started_at, finished_at, ok, info) VALUES ('audit.verify', now(), now(), true, '{"brokenSeq":null}')`,
  );
  await page.reload();
  await expect(page.getByText(/Nightly audit check on .*: no tampering found\./)).toBeVisible();
  await sql(`DELETE FROM system_job_runs WHERE job = 'audit.verify'`); // leave the page as other specs expect it
});

test('Stage 4: /sw.js (the runner phones\' service worker) is served from the app as JavaScript with the security headers, and caches no personal data', async ({ page }) => {
  const res = await page.request.get('/sw.js');
  expect(res.status()).toBe(200);
  const h = res.headers();
  expect(h['content-type']).toMatch(/javascript/);
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['x-frame-options']).toBe('DENY');
  expect(h['content-security-policy']).toContain("default-src 'self'");
  // The worker's own rules: only /field and the build's static files are kept on the phone (sw.test.ts covers each case).
  const body = await res.text();
  expect(body).toContain("'/field'");
  expect(body).toContain('/_next/static/');
});
