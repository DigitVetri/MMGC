// Stage 4 track D journey (functional, laptop): the MD enters a locker policy below the gold it holds → runs the check →
// "Gold held is above the insurance cover" in My actions; the position shows the lot under its locker, concern and
// purity; the drill-down opens the lot; the Excel downloads; the home card shows the gold held; the policy document is
// uploaded once; the policy is withdrawn in two steps with a reason.
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';
import { seedPositionWorld, type PositionSeed } from './position-insurance-seed';

let seed: PositionSeed;
test.beforeAll(async () => { seed = await seedPositionWorld(); });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

test('insurance check and gold position: policy below holdings → alert; position, drill-down, export, card', async ({ page }) => {
  await loginAs(page, E2E.md1);
  const policyNo = `E2E-${seed.lockerCode}`;

  // 1. A locker policy with a cover (₹1,000) far below the 10 g held there.
  await page.goto('/custody/insurance');
  await expect(page.getByRole('heading', { level: 1, name: 'Insurance' })).toBeVisible();
  await page.getByRole('link', { name: 'Add a policy' }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('heading', { name: 'New insurance policy' })).toBeVisible();
  await panel.getByLabel('Insurer').fill('New India Assurance');
  await panel.getByLabel('Policy number').fill(policyNo);
  await panel.getByLabel('Cover (₹)').fill('1000');
  await panel.getByLabel('Gold in counters and lockers').check();
  await panel.getByLabel(new RegExp(`Locker ${seed.lockerCode} \\(${seed.lockerCode}\\)`)).check();
  await panel.getByLabel('Valid from').fill('2026-01-01');
  await panel.getByLabel('Valid to').fill('2030-12-31');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByText('Policy saved.')).toBeVisible();
  await page.keyboard.press('Escape');

  // The live comparison already shows the locker above its cover.
  const row = page.getByRole('table', { name: 'Insurance check by coverage' }).getByRole('row', { name: new RegExp(seed.lockerCode) });
  await expect(row.getByText('Above the cover')).toBeVisible();

  // 2. Run the check → the MD's item.
  await page.getByRole('button', { name: 'Run the check now' }).click();
  await expect(page.getByText(/The check ran\./)).toBeVisible();
  await expect(page.getByRole('table', { name: 'Insurance checks of the last 30 days' }).getByRole('row', { name: new RegExp(seed.lockerCode) }).first()).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('link', { name: new RegExp(`Gold held is above the insurance cover \\(Locker ${seed.lockerCode}`) })).toBeVisible();

  // 3. The home card shows the gold held and opens the position.
  const card = page.getByTestId('gold-position-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText(/\d[\d,]*\.\d{3} g/);
  await page.getByRole('link', { name: 'Open the gold position' }).click();
  await expect(page).toHaveURL(/\/custody\/position$/);

  // 4. The position: the lot under its locker, concern and purity; the drill-down opens the lot.
  await expect(page.getByRole('heading', { level: 1, name: 'Gold position' })).toBeVisible();
  const locations = page.getByRole('table', { name: 'Gold held by location' });
  const lockerRow = locations.getByRole('row', { name: new RegExp(seed.lockerCode) });
  await expect(lockerRow).toContainText('10.000 g');
  await expect(page.getByRole('table', { name: 'Gold held by concern' }).getByRole('row', { name: /GRC/ })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Gold held by purity' }).getByRole('row', { name: /916/ })).toBeVisible();
  await lockerRow.click();
  await expect(page).toHaveURL(new RegExp(`open=loc\\.LOCATION%3A`));
  const drill = page.getByRole('dialog');
  await expect(drill.getByText('1 lot')).toBeVisible();
  const lotLink = drill.getByRole('link', { name: seed.lotNo });
  await expect(lotLink).toHaveAttribute('href', `/custody/lots/${seed.lotId}`);
  await lotLink.click();
  await expect(page).toHaveURL(new RegExp(`/custody/lots/${seed.lotId}$`));

  // 5. The Excel export downloads.
  await page.goto('/custody/position');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download Excel' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^gold-position-\d{4}-\d{2}-\d{2}\.xlsx$/);

  // 6. The policy document (once), then withdraw in two steps with a reason.
  await page.goto('/custody/insurance');
  await page.getByRole('table', { name: 'Insurance policies' }).getByRole('row', { name: new RegExp(policyNo) }).click();
  const detail = page.getByRole('dialog');
  await expect(detail.getByRole('heading', { name: policyNo })).toBeVisible();
  await detail.getByLabel('Policy document').setInputFiles({ name: 'policy.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(detail.getByRole('link', { name: 'Open the policy document' })).toBeVisible();
  await expect(detail.getByLabel('Policy document')).toHaveCount(0); // a document is never replaced
  await detail.getByLabel('Why is it withdrawn?').fill('Replaced by the group policy');
  await detail.getByRole('button', { name: 'Withdraw this policy' }).click();
  await detail.getByRole('button', { name: 'Yes, withdraw it' }).click();
  // The page refreshes with the policy withdrawn (the form goes away, so its brief "Policy withdrawn." may not be seen).
  await expect(detail.getByRole('status').filter({ hasText: /^Withdrawn on \d{1,2} [A-Z][a-z]{2} \d{4}: Replaced by the group policy$/ })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Withdraw this policy' })).toHaveCount(0);
});

test('only the MD manages policies; the position is refused to a Locker person', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await loginAs(page, E2E.locker1);
  await page.goto('/custody/position');
  await expect(page.getByRole('heading', { level: 1, name: 'Gold position' })).toHaveCount(0);
  const res = await page.request.post('/custody/insurance/upload', { multipart: { policyId: '00000000-0000-4000-8000-000000000000', idempotencyKey: 'x', file: { name: 'p.pdf', mimeType: 'application/pdf', buffer: PDF } }, headers: { origin: new URL(page.url()).origin } });
  expect(res.status()).toBe(403);
  const cross = await page.request.get('/custody/position/export', { headers: { 'sec-fetch-site': 'cross-site' } });
  expect(cross.status()).toBe(403);
  await ctx.close();
});
