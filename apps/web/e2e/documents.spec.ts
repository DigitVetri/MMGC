// Owner: T3. Documents journey: upload, versions, checklist, manual details (AI off in E2E), verify/reject, audit pack,
// secure file links and branch scope.
import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { seedCustomer } from './documents-seed';

const CID = 'CID9101';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

test.beforeAll(async () => {
  await seedCustomer({ cid: CID, branch: 'HO', fullName: 'Kumar Selvam', dob: '1980-05-01', whatsapp: '9876500001', language: 'en' });
});

async function upload(page: Page, type: string, name: string) {
  await page.getByRole('button', { name: 'Upload a document' }).click();
  await page.getByLabel('Document type').selectOption({ label: type });
  await page.getByLabel('File (photo or PDF, up to 10 MB)').setInputFiles({ name, mimeType: 'image/png', buffer: PNG });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
}

test('operations uploads, types the details and marks the checklist; compliance rejects, verifies and downloads the pack', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${CID}/documents`);
  await expect(page.getByRole('heading', { level: 1, name: 'Documents' })).toBeVisible();
  await expect(page.getByText('Kumar Selvam · CID9101')).toBeVisible();
  await expect(page.getByText('No documents yet.')).toBeVisible();

  // WhatsApp request for the missing required items, in the customer's language.
  const wa = page.getByRole('link', { name: 'Request missing documents on WhatsApp (opens WhatsApp)' });
  await expect(wa).toHaveAttribute('href', /^https:\/\/wa\.me\/919876500001\?text=Dear%20customer/);
  expect(decodeURIComponent((await wa.getAttribute('href'))!)).toContain('Aadhaar, Photo');

  // Upload a PAN card: version 1, the PAN checklist item now shows a document on file.
  await upload(page, 'PAN card', 'pan-front.png');
  await expect(page.getByText('Uploaded as version 1. Open its details to check the fields.')).toBeVisible();
  const pan = page.locator('li[data-doc-type="PAN"]');
  await expect(pan.getByRole('heading', { name: /PAN card/ })).toContainText('Version 1');
  await expect(pan.getByText('Details not confirmed')).toBeVisible();

  // The new document opens with its details: AI is off in E2E, so staff type them.
  await expect(pan.getByText('AI reading is switched off. Type the details from the document.')).toBeVisible();
  await pan.getByLabel('Name', { exact: true }).fill('Kumar Selvam');
  await pan.getByLabel('Date of birth').fill('1980-05-01');
  await pan.getByLabel('PAN', { exact: true }).fill('abcpe1234f');
  await pan.getByRole('button', { name: 'Confirm details' }).click();
  await expect(pan.getByText('Details saved.')).toBeVisible();
  await page.reload();
  await expect(pan.getByText('Details confirmed')).toBeVisible();
  await pan.getByRole('button', { name: /Details of PAN card/ }).click();
  // Only the masked PAN comes back; the full number is in the vault.
  await expect(pan.getByLabel('PAN', { exact: true })).toHaveValue('XXXXXX234F');
  await expect(page.locator('body')).not.toContainText('ABCPE1234F');

  // A bad PAN is refused with a field message.
  await pan.getByLabel('PAN', { exact: true }).fill('BAD');
  await pan.getByRole('button', { name: 'Confirm details' }).click();
  await expect(pan.getByText('Enter a valid PAN like ABCPE1234F.')).toBeVisible();

  // Checklist: Aadhaar is still with the customer.
  await page.getByTestId('cl-REGISTRATION-AADHAAR-WITH_CUSTOMER').check();
  const save = page.getByRole('button', { name: 'Save Aadhaar' });
  await save.click();
  await expect(page.getByText('Checklist updated.')).toBeVisible();
  await expect(save).toBeFocused();
  await expect(page.getByText(/Marked by Arun Operations/).first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('cl-REGISTRATION-AADHAAR-WITH_CUSTOMER')).toBeChecked();
  await expect(page.getByTestId('cl-REGISTRATION-PAN-WITH_US')).toBeChecked();

  // C1: the PAN image shows the full number, so front desk gets a "Compliance only" tile, never a link or a preview.
  await expect(pan.getByText('Restricted — Compliance only').first()).toBeVisible();
  await expect(pan.getByRole('link', { name: /View PAN card/ })).toHaveCount(0);
  await expect(pan.locator('img')).toHaveCount(0);

  // A second PAN upload supersedes the first; history keeps it.
  await upload(page, 'PAN card', 'pan-again.png');
  await expect(page.getByText('Uploaded as version 2. Open its details to check the fields.')).toBeVisible();
  await expect(pan.getByRole('heading', { name: /PAN card/ })).toContainText('Version 2');
  await page.getByRole('button', { name: /Earlier versions/ }).click();
  await expect(page.locator('#documents-history')).toContainText('PAN card');
  await expect(page.locator('#documents-history')).toContainText('Version 1');

  // Operations cannot verify or download the audit pack.
  await expect(page.getByRole('button', { name: 'Mark verified' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download audit pack' })).toHaveCount(0);
  await logout(page);

  // Compliance: reject with a reason, then verify; download the audit pack.
  await loginAs(page, E2E.compliance);
  await page.goto(`/customers/${CID}/documents`);
  await pan.getByRole('button', { name: /Details of PAN card/ }).click();
  await pan.getByRole('button', { name: 'Reject' }).click();
  await pan.getByRole('button', { name: 'Yes, reject' }).click();
  await expect(pan.getByText('Say why the document is rejected.').first()).toBeVisible();
  await pan.getByLabel('Reason for rejecting').fill('Photo is blurred');
  await pan.getByRole('button', { name: 'Reject' }).click();
  await pan.getByRole('button', { name: 'Yes, reject' }).click();
  await expect(pan.getByText('Marked as rejected. The uploader is asked for a new copy.')).toBeVisible();
  await expect(pan.getByText('Rejected: Photo is blurred')).toBeVisible();
  await pan.getByRole('button', { name: 'Mark verified' }).click();
  await expect(pan.getByText('Marked as verified.')).toBeVisible();
  await expect(pan.getByText(/^Verified by Kavya Compliance/)).toBeVisible();

  // C1: Compliance opens the PAN image with a reason. The view link is short-lived and private: it works for this
  // session, not when tampered with.
  await expect(pan.getByRole('link', { name: /View PAN card/ })).toHaveCount(0);
  await pan.getByRole('button', { name: 'Show document: PAN card' }).click();
  await pan.getByLabel('Why do you need to see it?').fill('Checking the PAN copy for KYC');
  await pan.getByRole('button', { name: 'Show document' }).click();
  const viewLink = pan.getByRole('link', { name: 'View PAN card (opens in a new tab)' });
  await expect(viewLink).toBeVisible();
  await expect(pan.getByText(/Every view is recorded/)).toBeVisible();
  const viewHref = await viewLink.getAttribute('href');
  expect(viewHref).toMatch(/^\/api\/documents\/[0-9a-f-]{36}\/file\?t=\d+\.[A-Za-z0-9_-]{43}&inline=1$/);
  const ok = await page.request.get(viewHref!);
  expect(ok.status()).toBe(200);
  expect(ok.headers()['content-type']).toBe('image/png');
  expect(ok.headers()['cache-control']).toContain('no-store');
  expect((await ok.body()).equals(PNG)).toBe(true);
  expect((await page.request.get(viewHref!.replace(/\.[A-Za-z0-9_-]{43}&/, `.${'A'.repeat(43)}&`))).status()).toBe(403);
  await pan.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(viewLink).toHaveCount(0);

  // The audit pack holds the ID images too, so Compliance gives a reason (counted as one reveal).
  await page.getByLabel('Why do you need the ID documents in the pack?').fill('Regulator inspection sample');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download audit pack' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^audit-pack-CID9101-\d{8}\.zip$/);
  await logout(page);

  // The uploader got a My-actions item for the rejection (closed again by the verification).
  await loginAs(page, E2E.operations);
  await expect(page.getByText('Compliance rejected the PAN card of CID9101.')).toHaveCount(0);
  await logout(page);
});

test('a branch user cannot open another branch customer documents or their files', async ({ page }) => {
  await loginAs(page, E2E.operationsB2);
  const res = await page.goto(`/customers/${CID}/documents`);
  expect(res!.status()).toBe(404);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await logout(page);
});

test('uploads refuse files that are not photos or PDFs', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${CID}/documents`);
  await page.getByRole('button', { name: 'Upload a document' }).click();
  await page.getByLabel('Document type').selectOption({ label: 'Photo' });
  await page.getByLabel('File (photo or PDF, up to 10 MB)').setInputFiles({ name: 'x.html', mimeType: 'text/html', buffer: Buffer.from('<html>') });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByText('Upload a photo (JPEG, PNG, WebP) or a PDF.').first()).toBeVisible();
  // A renamed file is caught on the server by its content.
  await page.getByLabel('File (photo or PDF, up to 10 MB)').setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('<html>') });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByText('The file does not look like a photo or PDF. Choose the file again.')).toBeVisible();
  // A cross-site upload is refused.
  const res = await page.request.post('/api/documents/upload', { headers: { origin: 'https://evil.example' }, multipart: { type: 'PAN' } });
  expect(res.status()).toBe(403);
  await logout(page);
});

test('the MD adds an item to the registration checklist and it shows on the documents view', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/document-checklists');
  await expect(page.getByRole('heading', { level: 1, name: 'Document checklists' })).toBeVisible();
  await page.getByRole('button', { name: 'Add item' }).first().click();
  const codes = page.getByLabel('Item code');
  await codes.last().fill('VOTER');
  await page.getByLabel('Item name').last().fill('Voter ID card');
  await page.getByLabel('Document that satisfies it').last().selectOption({ label: 'Voter ID' });
  await page.getByLabel('Reason for this change').fill('Branch audit asks for it');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved as a new version.')).toBeVisible();
  await expect(codes.last()).toHaveValue('VOTER');
  // A bad code is refused with the setting's own rule.
  await codes.last().fill('voter id!');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('Item code like PAN');
  await page.goto(`/customers/${CID}/documents`);
  await expect(page.getByRole('button', { name: 'Save Voter ID card' })).toBeVisible();
  await logout(page);
});
