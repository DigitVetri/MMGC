// Owner: 3a track A. Scheme editor (config v2): every money rule chosen explicitly, live sample, v1 upgrade banner.
import pg from 'pg';
import { expect, test, type Locator } from '@playwright/test';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

// Reruns without a database reset (retries) must still pass: never assume absolute versions or codes.
const run = Date.now().toString(36).toUpperCase();

const pick = (panel: Locator, legend: string, option: string) =>
  panel.getByRole('group', { name: legend, exact: true }).getByLabel(option, { exact: true }).check();

/** The sample numbers below are a test scheme, not MMGC's rules. */
async function chooseRules(panel: Locator) {
  await pick(panel, 'The interest rate is', 'Per month');
  await panel.getByLabel('Interest rate (%)').fill('3');
  await pick(panel, 'Which days are charged', 'The loan day, not the closing day');
  await pick(panel, 'How a monthly rate becomes a daily charge', 'Monthly rate ÷ 30 for each day');
  await pick(panel, 'Count a part month as a full month?', 'No — charge only the days');
  await panel.getByLabel('Minimum days of interest on closing').fill('15');
  await pick(panel, 'When interest falls due', 'Every so many days');
  await panel.getByLabel('Every how many days').fill('30');
  await pick(panel, 'Tenure in', 'Days');
  await panel.getByLabel('Tenure length').fill('365');
  await panel.getByLabel('Grace days after a due date').fill('7');
  await panel.getByLabel('Penal rate (%)').fill('2');
  await pick(panel, 'Penal is charged on', 'The overdue interest');
  await pick(panel, 'Penal starts', 'When interest is overdue');
  await pick(panel, 'Penal is charged from', 'From the end of the grace days');
  await pick(panel, 'Round amounts', 'To the paisa');
  await pick(panel, 'An exact half', 'Goes up');
  await pick(panel, 'Round', 'Each line of the breakdown');
  await panel.getByLabel('First', { exact: true }).selectOption('INTEREST');
  await panel.getByLabel('Second', { exact: true }).selectOption('PENAL');
  await panel.getByLabel('Third', { exact: true }).selectOption('PRINCIPAL');
}

test('an MD creates a v2 scheme choosing every rule, checks the sample, then adds a version', async ({ page }) => {
  const code = `GRC-${run}`;
  await loginAs(page, E2E.md1);
  await page.goto('/admin/schemes?open=new');
  const panel = page.getByRole('dialog', { name: 'Add scheme' });
  await panel.getByLabel('Code').fill(code);
  await panel.getByLabel('Name').fill(`GRC 3% ${run}`);
  await panel.getByLabel('Concern').selectOption({ label: 'GRC' });

  // Nothing is preselected: saving now names the missing rules.
  await panel.getByRole('button', { name: 'Create scheme' }).click();
  await expect(panel.getByText('Choose whether the rate is per month or per year.')).toBeVisible();
  await expect(panel.getByText('Choose every rule above to see a sample.')).toBeVisible();

  await chooseRules(panel);
  await panel.getByLabel('Maximum loan-to-value (%)').fill('75');
  // A bad per-purity rate is reported next to that purity's input.
  await panel.getByLabel('Ordinary').fill('abc');
  await panel.getByLabel('916 · 22K').fill('6,500');
  await panel.getByRole('button', { name: 'Create scheme' }).click();
  await expect(panel.getByLabel('Ordinary')).toHaveAccessibleDescription(/\S/);
  await panel.getByLabel('Ordinary').fill('');

  // Sample: ₹1,00,000 for 45 days at 3% a month ÷ 30, due every 30 days → ₹3,000 + ₹1,500. The ₹3,000 due on day 30 is
  // 15 days late by day 45; after 7 grace days, 8 days of penal at 2% a month: 3,00,000 × 2% × 8/30 = 1,600 paise = ₹16.
  const sample = panel.getByRole('region', { name: 'Try these rules' });
  await sample.getByLabel('Loan date').fill('2026-01-15');
  await expect(sample.getByText('₹1,00,000 × 3% a month ÷ 30 × 30 days = ₹3,000')).toBeVisible();
  await expect(sample.getByText('₹1,00,000 × 3% a month ÷ 30 × 15 days = ₹1,500')).toBeVisible();
  await expect(sample.getByText(/: ₹3,000 × 2% a month ÷ 30 × 8 days = ₹16$/)).toBeVisible();
  await expect(sample.getByText('₹1,04,516.00', { exact: true })).toBeVisible();
  await expect(sample.getByText('Feb 14, 2026 up to Feb 28, 2026 · 15 days')).toBeVisible();
  await sample.getByLabel('Number of days').fill('10');
  await sample.getByLabel('The loan is closed on the last day (applies the minimum days)').check();
  await expect(sample.getByText(/^Minimum 15 days of interest on closing/)).toBeVisible();

  await panel.getByRole('button', { name: 'Create scheme' }).click();
  const detail = page.getByRole('dialog', { name: `GRC 3% ${run}` });
  await expect(detail.getByRole('button', { name: 'Save as version 2' })).toBeVisible();
  await expect(detail.getByRole('group', { name: 'Round', exact: true }).getByLabel('Each line of the breakdown')).toBeChecked();
  await detail.getByLabel('Interest rate (%)').fill('2.75');
  await detail.getByRole('button', { name: 'Save as version 2' }).click();
  await expect(detail.getByText('Saved.')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Save as version 3' })).toBeVisible();
  await expect(detail.getByText(/^v2 · Meena MD/)).toBeVisible();
  await expect(detail.getByText(/2\.75% \/ month/)).toBeVisible();
});

test('a Stage 1 (v1) scheme shows "upgrade needed" until an MD chooses the assumed rules', async ({ page }) => {
  const code = `OLD-${run}`;
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO schemes (code, name, concern_id, loan_type) SELECT $1, $2, id, 'GOLD' FROM concerns WHERE code = 'GRC' RETURNING id`,
      [code, `Old scheme ${run}`],
    );
    const v1 = {
      interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7, penalRateBps: 0,
      penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '650000' }, emiMethod: null,
    };
    await client.query('INSERT INTO scheme_versions (scheme_id, version, config) VALUES ($1, 1, $2)', [rows[0]!.id, JSON.stringify(v1)]);
  } finally {
    await client.end();
  }

  await loginAs(page, E2E.md1);
  await page.goto('/admin/schemes');
  const row = page.locator('[data-row-id]').filter({ hasText: code });
  await expect(row.getByText('Upgrade needed')).toBeVisible();
  await page.getByRole('cell', { name: code, exact: true }).click();
  const detail = page.getByRole('dialog', { name: `Old scheme ${run}` });
  await expect(detail.getByText('Upgrade needed: choose these rules')).toBeVisible();
  await expect(detail.getByRole('listitem').filter({ hasText: 'When interest falls due' })).toBeVisible();

  await pick(detail, 'Which days are charged', 'The loan day, not the closing day');
  await pick(detail, 'When interest falls due', 'Every so many days');
  await detail.getByLabel('Every how many days').fill('30');
  await pick(detail, 'What one month of a loan is', 'Blocks of 30 days');
  await pick(detail, 'An exact half', 'Goes up');
  await pick(detail, 'Round', 'Each line of the breakdown');
  await detail.getByLabel('First', { exact: true }).selectOption('INTEREST');
  await detail.getByLabel('Second', { exact: true }).selectOption('PENAL');
  await detail.getByLabel('Third', { exact: true }).selectOption('PRINCIPAL');
  await detail.getByRole('button', { name: 'Save as version 2' }).click();
  await expect(detail.getByText('Saved.')).toBeVisible();
  await expect(detail.getByText('Upgrade needed: choose these rules')).toHaveCount(0);
  await expect(row.getByText('Upgrade needed')).toHaveCount(0);
});
