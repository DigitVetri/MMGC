import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { actionItems, and, createDb, eq, staff } from '@mmgc/db';
import { E2E_DATABASE_URL } from './env';
import { E2E } from './fixtures';
import { loginAs } from './helpers';
import { T4, seedT4 } from './t4-seed';

test.beforeAll(async () => { await seedT4(); });

test('Customer 360: header, F3 type split, F4 grouped loans with subtotals, expandable rows and Excel export', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${T4.cid}`);
  await expect(page.getByRole('heading', { level: 1, name: T4.name })).toBeVisible();
  const summary = page.getByRole('definition').filter({ hasText: 'XXXX XXXX 2346' });
  await expect(summary).toBeVisible();
  await expect(page.getByRole('link', { name: T4.phone })).toBeVisible(); // header strip: tap to call
  await expect(page.getByText('Aadhaar not verified').first()).toBeVisible();

  // Overview figures come from the opening balances.
  await expect(page.getByText('₹1,55,000').first()).toBeVisible();
  await expect(page.getByText('₹1,500.50').first()).toBeVisible();

  // 3a added a main-menu "Loans" link: the Customer 360's own tab is meant here.
  await page.getByRole('navigation', { name: 'Customer sections' }).getByRole('link', { name: 'Loans', exact: true }).click();
  await expect(page).toHaveURL(/tab=loans/);
  const split = page.getByRole('table', { name: /Loans by type/ });
  await expect(split.getByRole('row', { name: /^Gold/ })).toContainText('2');
  await expect(split.getByRole('row', { name: /^Car/ })).toContainText('0');
  await expect(split.getByRole('row', { name: /^Total 3/ })).toContainText('₹1,56,500.50');

  const grouped = page.getByRole('table', { name: /Loans grouped by type/ });
  await expect(grouped.getByRole('row', { name: /Gold subtotal/ })).toContainText('₹1,31,200.50');
  await expect(grouped.getByRole('row', { name: /Bike subtotal/ })).toContainText('₹25,300');
  await expect(grouped.getByRole('row', { name: /Grand total/ })).toContainText('₹1,56,500.50');
  // Running # continues across groups; S.No is the sheet's.
  const bikeRow = grouped.locator('tr', { hasText: 'MAX578' });
  await expect(bikeRow.locator('td').first()).toHaveText('3');
  await expect(bikeRow).toContainText('14');

  const expand = page.getByRole('button', { name: 'Show details for MAX578' });
  await expand.click();
  await expect(page.getByRole('button', { name: 'Hide details for MAX578' })).toHaveAttribute('aria-expanded', 'true');
  await expect(grouped.getByText('TN38AB1234')).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download Excel' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^loans-CID9401-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const bytes = readFileSync((await file.path())!);
  expect([...bytes.subarray(0, 2)]).toEqual([0x50, 0x4b]);
});

test('Customer 360 is branch-scoped: another branch\'s customer looks like not found, and the export is refused', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${T4.otherBranchCid}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Customer not found' })).toBeVisible();
  await expect(page.getByText(T4.otherBranchName)).toHaveCount(0);
  const r = await page.request.get(`/customers/${T4.otherBranchCid}/loans-export`);
  expect(r.status()).toBe(404);
  // A malformed key is "not found" too, never an error page.
  await page.goto('/customers/not-a-cid');
  await expect(page.getByRole('heading', { level: 1, name: 'Customer not found' })).toBeVisible();
  expect((await page.request.get('/customers/CID12/loans-export')).status()).toBe(404);
});

test('notes: a pinned note with an @mention reaches the colleague\'s My actions and the timeline', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${T4.cid}?tab=notes`);
  await page.getByLabel('Note', { exact: true }).fill('Customer asked to move the visit to Friday.');
  await page.getByLabel('Search colleagues').fill('Kavya');
  await page.getByRole('button', { name: 'Mention Kavya Compliance' }).click();
  await expect(page.getByRole('button', { name: 'Remove Kavya Compliance' })).toBeVisible();
  await page.getByLabel('Pin this note to the top').check();
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByText('Note saved.')).toBeVisible();
  const note = page.getByRole('listitem').filter({ hasText: 'Customer asked to move the visit to Friday.' });
  await expect(note.getByText('Pinned')).toBeVisible();
  await expect(note.getByText('Mentioned: Kavya Compliance')).toBeVisible();
  await note.getByRole('button', { name: /^Unpin note by/ }).click();
  await expect(note.getByText('Pinned')).toHaveCount(0);

  const { db, pool } = createDb(E2E_DATABASE_URL, { max: 1 });
  try {
    const [kavya] = await db.select({ id: staff.id }).from(staff).where(eq(staff.mobile, E2E.compliance.mobile));
    const items = await db.select().from(actionItems).where(and(eq(actionItems.assigneeStaffId, kavya!.id), eq(actionItems.kind, 'customer360.mention')));
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items[0]!.href).toBe(`/customers/${T4.cid}?tab=notes`);
  } finally {
    await pool.end();
  }

  await page.getByRole('link', { name: 'Timeline' }).click();
  await expect(page.getByRole('list', { name: /newest first/ }).getByText('Note added').first()).toBeVisible();
});

test('nominees: shares must add up to at most 100%', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${T4.cid}`);
  await page.getByRole('button', { name: 'Edit nominees' }).click();
  await page.getByRole('button', { name: 'Add nominee' }).click();
  const n1 = page.getByRole('group', { name: 'Nominee 1' });
  await n1.getByLabel('Name').fill('Lakshmi');
  await n1.getByLabel('Relation').fill('Wife');
  await n1.getByLabel('Share (%)').fill('70');
  await page.getByRole('button', { name: 'Add nominee' }).click();
  const n2 = page.getByRole('group', { name: 'Nominee 2' });
  await n2.getByLabel('Name').fill('Ravi');
  await n2.getByLabel('Relation').fill('Son');
  await n2.getByLabel('Share (%)').fill('40');
  await page.getByRole('button', { name: 'Save nominees' }).click();
  await expect(page.getByText(/add up to more than 100%/)).toBeVisible();
  await n2.getByLabel('Share (%)').fill('30');
  await page.getByRole('button', { name: 'Save nominees' }).click();
  await expect(page.getByText('Nominees saved.')).toBeVisible();
  await expect(page.getByText('Lakshmi')).toBeVisible();
  await expect(page.getByText('70%')).toBeVisible();
});

test('complaints: open from the 360 with an owner, then resolve it in the register', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${T4.cid}`);
  await page.getByText('Open a complaint').click();
  await page.getByLabel('Category').selectOption('SERVICE');
  await page.getByLabel('What happened').fill('Waited two hours at the counter.');
  await page.getByLabel('Owner').selectOption({ label: E2E.operations.name });
  await page.getByRole('button', { name: 'Open complaint' }).click();
  await expect(page.getByText('Complaint opened.')).toBeVisible();

  await page.goto('/complaints');
  await expect(page.getByRole('heading', { level: 1, name: 'Complaints' })).toBeVisible();
  const row = page.locator('[data-row-id]').filter({ hasText: T4.name }).first();
  await row.click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByText('Waited two hours at the counter.')).toBeVisible();
  await panel.getByLabel('Status').selectOption('RESOLVED');
  await panel.getByRole('button', { name: 'Save changes' }).click();
  await expect(panel.getByText('Write how the complaint was resolved.')).toBeVisible();
  await panel.getByLabel('Resolution').fill('Apologised; token system explained.');
  await panel.getByRole('button', { name: 'Save changes' }).click();
  await expect(panel.getByText('Complaint saved.')).toBeVisible();
  await page.keyboard.press('Escape');
  // Resolved complaints leave the default (open) view.
  await expect(page.locator('[data-row-id]').filter({ hasText: 'Waited two hours' })).toHaveCount(0);
});

test('referral partners: an MD adds a partner; operations links the customer to it', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/referrals');
  await page.getByRole('link', { name: 'Add partner' }).click();
  const panel = page.getByRole('dialog');
  await panel.getByLabel('Name').fill('Sri Lakshmi Jewellers');
  await panel.getByLabel('Phone').fill('98765 00001');
  await panel.getByLabel('Type').selectOption('JEWELLER');
  await panel.getByRole('button', { name: 'Add partner' }).click();
  await expect(panel.getByText('Partner added.')).toBeVisible();
  await page.goto(`/customers/${T4.cid}`);
  await page.getByLabel('Referral partner').selectOption({ label: 'Sri Lakshmi Jewellers' });
  await page.getByRole('button', { name: 'Save referral' }).click();
  await expect(page.getByText('Referral saved.')).toBeVisible();
  await page.goto('/referrals');
  await expect(page.locator('[data-row-id]').filter({ hasText: 'Sri Lakshmi Jewellers' })).toContainText('1');
});
