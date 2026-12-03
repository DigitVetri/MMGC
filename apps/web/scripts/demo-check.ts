/**
 * Smoke check of the sample-data app (demo-seed.ts) through the real UI: signs in as the MD (PIN + 2-step code from the
 * sign-in file the seed writes), opens every main screen and reports the ones that fail (HTTP error, error page, or a
 * browser console error). Read-only apart from signing in. Screenshots go to DEMO_SHOTS (default /tmp/mmgc-demo-shots).
 *
 *   DEMO_LOGIN_FILE=…/presenter-login.md pnpm exec tsx scripts/demo-check.ts
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { authenticator } from 'otplib';

const base = process.env.DEMO_URL ?? 'http://localhost:3300';
const shots = process.env.DEMO_SHOTS ?? '/tmp/mmgc-demo-shots';
const loginFile = process.env.DEMO_LOGIN_FILE;
if (!loginFile) throw new Error('Set DEMO_LOGIN_FILE to the sign-in file the seed wrote.');
const text = readFileSync(loginFile, 'utf8');
const pin = /PIN: (\d{6})/.exec(text)![1]!;
// DEMO_AS: whose sign-in to use (a name in the sign-in file; default the MD). DEMO_ROUTES: comma-separated routes instead of the list.
const as = process.env.DEMO_AS ?? 'R. Senthil Kumar';
const block = text.slice(text.lastIndexOf(`${as} —`)).split('\n\n')[0]!;
const mobile = /Mobile: (\d{10})/.exec(block)![1]!;
const secret = /2-step secret[^:]*: `?([A-Z2-7]{16,})`?/.exec(block)?.[1] ?? null;

const ROUTES = [
  '/', '/search', '/approvals', '/customers', '/customers/CID1021', '/customers/new', '/referrals', '/complaints',
  '/appraisals', '/loans', '/loans/new', '/loans/close', '/loans/part-release', '/loans/top-up', '/loans/top-up-eligible', '/loans/renew',
  '/loans/renewals-due', '/loans/emi-overdue', '/payments', '/purchases', '/purchases/new', '/stock', '/field',
  '/custody', '/custody/lots', '/custody/position', '/custody/locations', '/custody/transit', '/custody/audits', '/custody/insurance', '/custody/opening',
  '/accounts/payouts', '/accounts/ledger', '/policies/report',
  '/admin/settings', '/admin/staff', '/admin/org', '/admin/schemes', '/admin/gold-rates', '/admin/templates', '/admin/workflow', '/admin/policies',
  '/admin/imported-loans', '/admin/import', '/admin/document-checklists', '/admin/audit', '/appraisals/settings',
];

mkdirSync(shots, { recursive: true });
const browser = await chromium.launch();
const problems: string[] = [];
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const consoleErrors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(process.env.DEMO_VERBOSE ? m.text() : m.text().slice(0, 200)); });
  await page.goto(`${base}/login`);
  await page.getByLabel('Mobile number').fill(mobile);
  await page.getByLabel('PIN', { exact: true }).fill(pin);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  if (secret) {
    await page.waitForURL('**/login/2fa');
    await page.getByLabel('6-digit code').fill(authenticator.generate(secret));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });

  // Loan pages of the seeded loans, found from the loans list.
  const extra: string[] = [];
  await page.goto(`${base}/loans`);
  for (const sub of ['GL-AP-1050', 'GL-AP-1051', 'GL-AP-1042']) {
    const href = await page.locator(`a:has-text("${sub}")`).first().getAttribute('href').catch(() => null);
    if (href) extra.push(href);
  }
  for (const route of process.env.DEMO_ROUTES ? process.env.DEMO_ROUTES.split(',') : [...ROUTES, ...extra]) {
    consoleErrors.length = 0;
    const res = await page.goto(`${base}${route}`, { timeout: 120_000 }).catch((e: Error) => { problems.push(`${route}: ${e.message.split('\n')[0]}`); return null; });
    if (!res) continue;
    await page.waitForLoadState('load');
    const body = await page.locator('body').innerText();
    const name = route.replace(/[^a-z0-9]+/gi, '_') || 'home';
    if (!process.env.DEMO_NO_SHOTS) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true, caret: 'initial' });
    const bad = res.status() >= 400 ? `HTTP ${res.status()}`
      : /Something went wrong|Application error|Unhandled Runtime Error|This page could not be found/i.test(body) ? 'error page' : null;
    if (bad) problems.push(`${route}: ${bad} — ${body.slice(0, 160).replace(/\s+/g, ' ')}`);
    else if (consoleErrors.length) problems.push(`${route}: console — ${consoleErrors[0]}`);
    console.log(`${bad ? '✗' : consoleErrors.length ? '!' : '✓'} ${route}`);
  }
} finally {
  await browser.close();
}
console.log(problems.length ? `\n${problems.length} problem(s):\n${problems.join('\n')}` : '\nEvery screen opened.');
