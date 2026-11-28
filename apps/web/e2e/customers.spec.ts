import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

// Synthetic, Verhoeff-valid test Aadhaar number (no real person).
const AADHAAR = '234123412346';
/** A second one for the reveal journey (the same Aadhaar twice is a duplicate, by design). */
const AADHAAR_2 = '567856785670';

/** The signed-in staff member's registration draft (keys are per staff: mmgc.registration.draft.v1:<staffId>). */
const readDraft = (page: Page) => page.evaluate(() => {
  const k = Object.keys(localStorage).find((x) => x.startsWith('mmgc.registration.draft.v1:'));
  return k ? localStorage.getItem(k) : null;
});

/** Unique per retry so a retried test never trips over its own earlier customer. */
const uniq = (n: number, retry: number) => `9${String(700_000_000 + retry * 1000 + n).padStart(9, '0')}`;

async function registerManually(page: Page, opts: { name: string; mobile: string; aadhaar?: string; pan?: string; dob?: string }) {
  await page.goto('/customers/new');
  await expect(page.getByRole('heading', { name: 'Step 1 of 5: Aadhaar' })).toBeVisible();
  await page.getByRole('button', { name: 'Enter details manually' }).click();
  if (opts.aadhaar) await page.getByLabel('Aadhaar number').fill(opts.aadhaar);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Step 2 of 5: Details' })).toBeVisible();
  await page.getByLabel('Full name').fill(opts.name);
  await page.getByLabel('Date of birth').fill(opts.dob ?? '1980-05-17');
  await page.getByLabel('Address').fill('12 Gandhi Street, Coimbatore');
  await page.getByLabel('Pincode').fill('641001');
  await page.getByLabel('Mobile 1').fill(opts.mobile);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Step 3 of 5: PAN and bank' })).toBeVisible();
  if (opts.pan) {
    await page.getByLabel('PAN', { exact: true }).fill(opts.pan);
    await page.getByLabel('Name on PAN').fill(opts.name);
    await expect(page.getByText('Name match 100%')).toBeVisible();
  }
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Step 4 of 5: Duplicate check' })).toBeVisible();
}

async function save(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Step 5 of 5: Review and save' })).toBeVisible();
  await page.getByRole('button', { name: 'Save customer' }).click();
  const done = page.getByRole('heading', { name: /Registered as CID\d{4,}/ });
  await expect(done).toBeVisible();
  return (await done.textContent())!.match(/CID\d{4,}/)![0];
}

test('Operations registers a customer by hand; the vault keeps the numbers, the list masks them', async ({ page }, info) => {
  const mobile = uniq(1, info.retry);
  const name = `Kumaravel Ramasamy ${info.retry}`;
  await loginAs(page, E2E.operations);
  await registerManually(page, { name, mobile, aadhaar: AADHAAR, pan: 'ABCPK1234F' });
  await expect(page.getByText('No possible duplicates found.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('XXXX XXXX 2346 · Typed by hand (not verified)')).toBeVisible();
  await expect(page.getByText('XXXXXX234F')).toBeVisible();
  await page.getByRole('checkbox', { name: 'May MMGC send offers on WhatsApp?' }).check();
  await page.getByRole('button', { name: 'Save customer' }).click();
  const done = page.getByRole('heading', { name: /Registered as CID\d{4,}/ });
  await expect(done).toBeVisible();
  const cid = (await done.textContent())!.match(/CID\d{4,}/)![0];
  // The draft is cleared on save.
  expect(await readDraft(page)).toBeNull();

  await page.getByRole('link', { name: 'Open customer' }).click();
  await expect(page).toHaveURL(new RegExp(`/customers\\?open=${cid}$`));
  const panel = page.getByRole('dialog', { name });
  await expect(panel).toBeVisible();
  // The panel is the Customer 360: masked Aadhaar + QR status in its header strip, the flag in header and overview.
  const header = panel.getByLabel('Customer details');
  await expect(header.getByText('XXXX XXXX 2346')).toBeVisible();
  await expect(header.getByText('Aadhaar QR not scanned')).toBeVisible();
  await expect(panel.getByText('Aadhaar not verified').first()).toBeVisible();
  await expect(panel.getByText('XXXXXX234F')).toBeVisible();
  await expect(panel.getByRole('button', { name: /Show full/ })).toHaveCount(0);
  // The list shows the mobile partly hidden.
  const row = page.locator(`[data-row-id="${cid}"]`);
  await expect(row).toContainText(`${mobile.slice(0, 2)}XXXX${mobile.slice(-4)}`);
  await expect(page.locator('main')).not.toContainText(AADHAAR);
  // Consent given at registration, withdrawn from the panel; dates show as DD-MM-YYYY.
  await expect(panel.getByText('17-05-1980')).toBeVisible();
  await expect(panel.getByText('The customer agreed to receive offers on WhatsApp.')).toBeVisible();
  await panel.getByRole('button', { name: 'Stop WhatsApp offers' }).click();
  await expect(panel.getByText('Saved: no more WhatsApp offers to this customer.')).toBeVisible();
  await expect(panel.getByText('No offers on WhatsApp.')).toBeVisible();
});

test('a possible duplicate needs "a different person" and a reason, and is flagged', async ({ page }, info) => {
  const mobile = uniq(2, info.retry);
  await loginAs(page, E2E.operations);
  await registerManually(page, { name: `Lakshmi Narayanan ${info.retry}`, mobile });
  await save(page);
  await registerManually(page, { name: `Laxmi Narayanan ${info.retry}`, mobile });
  await expect(page.getByText(/1 customer may be the same person/)).toBeVisible();
  await expect(page.getByText('Same mobile')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Tick “This is a different person”, or go back and correct the details.')).toBeVisible();
  await page.getByRole('checkbox', { name: 'This is a different person' }).check();
  await page.getByLabel('Why is this a different person?').fill('Sister-in-law sharing the family phone');
  const cid = await save(page);
  await page.getByRole('link', { name: 'Open customer' }).click();
  await expect(page.getByRole('dialog').getByText('Possible duplicate').first()).toBeVisible();
  expect(cid).toMatch(/^CID\d{4,}$/);
});

test('search by mobile goes by POST (never in the URL); Back closes the panel and keeps the results (F2)', async ({ page }, info) => {
  const mobile = uniq(3, info.retry);
  const name = `Meenakshi Sundaram ${info.retry}`;
  await loginAs(page, E2E.operations);
  await registerManually(page, { name, mobile });
  const cid = await save(page);
  await page.goto('/customers');
  await page.getByLabel('Search customers').fill(mobile);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText(/1 customer matches/)).toBeVisible();
  expect(page.url()).not.toContain(mobile);
  expect(page.url()).not.toContain(mobile.slice(-4));
  await page.locator(`[data-row-id="${cid}"]`).click();
  await expect(page.getByRole('dialog', { name })).toBeVisible();
  expect(page.url()).not.toContain(mobile);
  // The full number is shown only on the customer's own panel.
  await expect(page.getByRole('dialog').getByRole('link', { name: mobile })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText(/1 customer matches/)).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(1);
});

test('branch staff only see their own branch', async ({ page }, info) => {
  const name = `Branch Scoped ${info.retry}`;
  await loginAs(page, E2E.operations);
  await registerManually(page, { name, mobile: uniq(4, info.retry) });
  await save(page);
  await page.context().clearCookies();
  await loginAs(page, E2E.operationsB2);
  await page.goto('/customers');
  await page.getByLabel('Search customers').fill(name);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText(/No customers match/).first()).toBeVisible();
});

test('Compliance reveals a full Aadhaar number after giving a reason', async ({ page }, info) => {
  const name = `Reveal Person ${info.retry}`;
  await loginAs(page, E2E.operations);
  await registerManually(page, { name, mobile: uniq(5, info.retry), aadhaar: AADHAAR_2 });
  const cid = await save(page);
  await page.context().clearCookies();
  await loginAs(page, E2E.compliance);
  await page.goto(`/customers?open=${cid}`);
  const panel = page.getByRole('dialog', { name });
  await panel.getByRole('button', { name: 'Show full Aadhaar number' }).click();
  await panel.getByLabel('Why do you need the full number?').fill('Bank asked to confirm the KYC record');
  await panel.getByRole('button', { name: 'Show number' }).click();
  await expect(panel.getByText(AADHAAR_2)).toBeVisible();
  await expect(panel.getByText('Shown for one minute. This view is recorded in the audit log.')).toBeVisible();
  await panel.getByRole('button', { name: 'Hide' }).click();
  await expect(panel.getByText(AADHAAR_2)).toBeHidden();
});

test('the registration draft survives a reload, without the full numbers', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/customers/new');
  await page.getByRole('button', { name: 'Enter details manually' }).click();
  await page.getByLabel('Aadhaar number').fill(AADHAAR);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Full name').fill('Draft Person');
  await page.reload();
  await expect(page.getByText(/We restored the registration you started earlier/)).toBeVisible();
  const draft = await readDraft(page);
  expect(draft).toContain('Draft Person');
  expect(draft).not.toContain(AADHAAR);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByLabel('Full name')).toHaveValue('Draft Person');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByLabel('Aadhaar number')).toHaveValue('');
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(page.getByRole('button', { name: 'Enter details manually' })).toBeVisible();
});
