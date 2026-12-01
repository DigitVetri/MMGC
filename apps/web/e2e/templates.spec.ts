// Owner: 3a track E. The MD edits the loan agreement wording: preview with sample data, placeholder validation,
// saving a new version.
import { expect, test } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

test('the MD previews the agreement wording, is told about a bad placeholder, and saves a new version', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.getByRole('link', { name: 'Document templates' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Document templates' })).toBeVisible();
  // Specs that book a loan publish a FINAL English version first (decision Q4), so the current version depends on order.
  const current = Number((await page.getByText(/Current English version: \d+/).textContent())!.match(/(\d+)/)![1]);
  expect(current).toBeGreaterThanOrEqual(2);
  const next = current + 1;

  const body = page.getByRole('textbox', { name: 'Wording', exact: true });
  await expect(body).toHaveValue(/\{\{schemeTerms\}\}/);

  // Preview the current wording with sample data: the PDF is shown inline.
  await page.getByRole('button', { name: 'Preview with sample data' }).click();
  const frame = page.getByTitle('Preview of the loan agreement');
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute('src', /^blob:/);
  const head = await frame.evaluate(async (el: HTMLIFrameElement) => {
    const bytes = new Uint8Array(await (await fetch(el.src)).arrayBuffer());
    return { magic: String.fromCharCode(...bytes.slice(0, 5)), size: bytes.length };
  });
  expect(head.magic).toBe('%PDF-');
  expect(head.size).toBeGreaterThan(20_000);

  // An unknown placeholder is refused and named.
  await body.fill('## Agreement\n\nLoan {{loanNo}} for {{customerPhone}}.\n\n{{schemeTerms}}');
  await page.getByRole('button', { name: `Save as version ${next}` }).click();
  await expect(page.getByText(/Unknown placeholder \{\{customerPhone\}\}/).first()).toBeVisible();

  // The agreement must state the scheme terms.
  await body.fill('## Agreement\n\nLoan {{loanNo}} for {{customerName}}.');
  await page.getByRole('button', { name: `Save as version ${next}` }).click();
  await expect(page.getByText(/must include \{\{schemeTerms\}\}/).first()).toBeVisible();

  // Placeholders are inserted where the cursor is.
  await body.fill('## Agreement\n\nLoan  for {{customerName}}.\n\n');
  await body.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(19, 19));
  await page.getByRole('button', { name: /\{\{loanNo\}\}/ }).click();
  await body.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length));
  await page.getByRole('button', { name: /\{\{schemeTerms\}\}/ }).click();
  await expect(body).toHaveValue('## Agreement\n\nLoan {{loanNo}} for {{customerName}}.\n\n{{schemeTerms}}');
  // Decision 6.2 (1 Dec): the agreement also needs the amount and the jewel list.
  await page.getByLabel('Note (optional)').fill('E2E wording');
  await page.getByRole('button', { name: `Save as version ${next}` }).click();
  await expect(page.getByText(/must include \{\{principal\}\}, \{\{jewelTable\}\}/).first()).toBeVisible();
  await body.fill('## Agreement\n\nLoan {{loanNo}} for {{customerName}}, amount {{principal}}.\n\n{{schemeTerms}}\n\n{{jewelTable}}');

  await page.getByLabel('Note (optional)').fill('E2E wording');
  // The editor starts from the current version's status (a FINAL when a booking spec published one): save a DRAFT here.
  await page.getByLabel('Mark as DRAFT').check();
  await page.getByRole('button', { name: `Save as version ${next}` }).click();
  await expect(page.getByText(`Saved as version ${next}.`, { exact: false })).toBeVisible();
  await expect(page.getByText(`Current English version: ${next}`)).toBeVisible();
  await expect(page.getByRole('button', { name: `Save as version ${next + 1}` })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'E2E wording' });
  await expect(row).toContainText('Meena MD');
  await expect(row).toContainText('Draft');

  // Tamil has no version yet; loading an English version gives a starting point.
  await page.getByRole('link', { name: 'Tamil' }).click();
  await expect(page.getByText(/There is no Tamil version yet/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save as version 1' })).toBeVisible();

  // An English version id given to the Tamil editor is ignored: it starts from the current English version as usual.
  const href = await page.getByRole('link', { name: 'Load version 2 into the editor' }).getAttribute('href');
  const v2 = new URL(href!, 'http://x').searchParams.get('from');
  await page.goto(`/admin/templates?lang=ta&from=${v2}`);
  await expect(page.getByText(`Starting from version ${next} (English).`)).toBeVisible();
  await expect(page.getByText(/Starting from version 2/)).toHaveCount(0);
  await page.goto(`/admin/templates?lang=en&from=${v2}`);
  await expect(page.getByText('Starting from version 2 (English).')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Wording', exact: true })).toHaveValue(/\{\{schemeTerms\}\}/);
});
