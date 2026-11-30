// T7: the whole Stage 2 product in one journey, across the six tracks' screens.
// QR → registration with document photos → duplicate warning → Compliance verifies a document and reveals an Aadhaar
// (audited, gone from the page after Hide) → MD imports a sheet → Customer 360 figures equal the sheet to the paisa →
// Excel export. Everything is synthetic: the QR is signed with this run's throwaway key (aadhaar-signer.ts), the
// Aadhaar numbers are made-up Verhoeff-valid numbers and the sheet's people are invented.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { formatINR } from '@mmgc/domain';
import { buildSecureQr, qrPng } from '@mmgc/kyc/testing';
import { e2eQrSigner } from './aadhaar-signer';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { XLSX_MIME, importSheet, sheetCustomers, type SheetCustomer } from './import-fixtures';

test.describe.configure({ mode: 'serial' });

/** Made-up, Verhoeff-valid Aadhaar number for the second person (not used by any other spec). */
const RELATIVE_AADHAAR = '482148214823';
/** A retry of this serial group starts over, so everything a run saves is unique per retry. */
const run = () => test.info().retry;
const mobile = () => `96000123${String(40 + run()).padStart(2, '0')}`;
const sheet = () => ({ tag: `stage2-journey-r${run()}`, firstCid: 7301 + run() * 10, followBy: 'MURUGAN J' });

const rupees = (paise: bigint) => formatINR(paise, { paise: 'auto' });
const toPaise = (r: number | undefined) => BigInt(Math.round((r ?? 0) * 100));

async function jpeg(label: string): Promise<Buffer> {
  return sharp({ create: { width: 640, height: 400, channels: 3, background: '#e8e2d4' } })
    .composite([{ input: Buffer.from(`<svg width="640" height="400"><text x="40" y="200" font-size="40">${label}</text></svg>`) }])
    .jpeg().toBuffer();
}

let qrCid = '';
let relativeCid = '';

test('Operations registers a customer from a signed Aadhaar QR, with PAN and passbook photos', async ({ page }) => {
  test.setTimeout(180_000);
  const { qrText } = await buildSecureQr({
    privateKeyPem: e2eQrSigner().privateKeyPem, mobile: mobile(),
    fields: { name: 'Journey Synthetic Person', referenceId: `48292026112810300${String(run()).padStart(4, '0')}`, dob: `14-03-${1979 - run()}`, gender: 'M', careOf: 'S/O: Journey Parent' },
  });
  await loginAs(page, E2E.operations);
  await page.goto('/customers/new');
  await page.getByLabel('Upload photo or PDF').setInputFiles({ name: 'aadhaar.png', mimeType: 'image/png', buffer: Buffer.from(await qrPng(qrText)) });
  await expect(page.getByText('Aadhaar QR verified. The details below come from UIDAI\'s signed QR.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('XXXX XXXX 4829')).toBeVisible();
  expect(page.url()).not.toMatch(/\d{6,}/);
  await page.getByRole('button', { name: 'Continue' }).click();

  // Details come from the QR; DOB is locked. The mobile is checked against the QR's mobile hash on the server.
  await expect(page.getByLabel('Full name')).toHaveValue('Journey Synthetic Person');
  await expect(page.getByLabel('Date of birth')).toHaveValue(`${1979 - run()}-03-14`);
  await page.getByLabel('Mobile 1', { exact: true }).fill(mobile());
  await page.getByRole('button', { name: 'Check mobile 1 against Aadhaar' }).click();
  await expect(page.getByText('Matches the Aadhaar-linked mobile')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  // PAN + passbook: the numbers go to the vault with the save, the photos to the documents route after it.
  await page.getByLabel('PAN', { exact: true }).fill('AJRPS4821K');
  await page.getByLabel('Name on PAN').fill('Journey Synthetic Person');
  await page.getByLabel('Photo of the PAN card').setInputFiles({ name: 'pan.jpg', mimeType: 'image/jpeg', buffer: await jpeg('PAN') });
  await page.getByLabel('Photo of the passbook or cancelled cheque').setInputFiles({ name: 'passbook.jpg', mimeType: 'image/jpeg', buffer: await jpeg('BOOK') });
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('No possible duplicates found.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Save customer' }).click();
  const done = page.getByRole('heading', { name: /Registered as CID\d{4,}/ });
  await expect(done).toBeVisible();
  qrCid = (await done.textContent())!.match(/CID\d{4,}/)![0];
  await expect(page.getByText('2 document photos uploaded.')).toBeVisible({ timeout: 30_000 });

  // The side panel is the Customer 360: QR verified, Aadhaar-linked mobile, both documents on file.
  await page.getByRole('link', { name: 'Open customer' }).click();
  const panel = page.getByRole('dialog', { name: 'Journey Synthetic Person' });
  await expect(panel.getByText('Aadhaar QR verified').first()).toBeVisible();
  await expect(panel.getByText('Aadhaar-linked')).toBeVisible();
  // I9: the photo UIDAI signed in the QR is the customer's photo.
  await expect(panel.getByRole('img', { name: 'Photo of Journey Synthetic Person' })).toBeVisible();
  await panel.getByRole('link', { name: 'Documents', exact: true }).click();
  await expect(panel.locator('li[data-doc-type="PAN"]')).toBeVisible();
  await expect(panel.locator('li[data-doc-type="PASSBOOK"]')).toBeVisible();
  await expect(panel.locator('li[data-doc-type="PHOTO"]')).toContainText('From Aadhaar QR');
  // C1: the PAN and passbook images show full numbers: front desk gets the Compliance-only tile, no link.
  await expect(panel.locator('li[data-doc-type="PAN"]').getByText('Restricted — Compliance only')).toBeVisible();
  await expect(panel.locator('li[data-doc-type="PAN"]').getByRole('link', { name: /View/ })).toHaveCount(0);
});

test('a second registration with the same mobile is warned as a possible duplicate and needs a reason', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto('/customers/new');
  await page.getByRole('button', { name: 'Enter details manually' }).click();
  await page.getByLabel('Aadhaar number').fill(RELATIVE_AADHAAR);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Full name').fill('Journey Relative');
  await page.getByLabel('Date of birth').fill(`${1982 - run()}-07-02`);
  await page.getByLabel('Address').fill('12 Gandhi Street, Coimbatore');
  await page.getByLabel('Pincode').fill('641001');
  await page.getByLabel('Mobile 1', { exact: true }).fill(mobile());
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/may be the same person/)).toBeVisible();
  await expect(page.getByText('Same mobile').first()).toBeVisible();
  await expect(page.getByText(qrCid)).toBeVisible();
  await page.getByRole('checkbox', { name: 'This is a different person' }).check();
  await page.getByLabel('Why is this a different person?').fill('Wife of the customer, shares the family phone');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Save customer' }).click();
  const done = page.getByRole('heading', { name: /Registered as CID\d{4,}/ });
  await expect(done).toBeVisible();
  relativeCid = (await done.textContent())!.match(/CID\d{4,}/)![0];
});

test('Compliance verifies the PAN photo and reveals an Aadhaar with a reason (audited, gone after Hide)', async ({ page }) => {
  await loginAs(page, E2E.compliance);
  await page.goto(`/customers/${qrCid}?tab=documents`);
  const pan = page.locator('li[data-doc-type="PAN"]');
  await pan.getByRole('button', { name: /Details of PAN card/ }).click();
  await pan.getByRole('button', { name: 'Mark verified' }).click();
  await expect(pan.getByText('Marked as verified.')).toBeVisible();

  await page.goto(`/customers?open=${relativeCid}`);
  const panel = page.getByRole('dialog', { name: 'Journey Relative' });
  await panel.getByRole('button', { name: 'Show full Aadhaar number' }).click();
  await panel.getByLabel('Why do you need the full number?').fill('Bank asked to confirm the KYC record');
  await panel.getByRole('button', { name: 'Show number' }).click();
  await expect(panel.getByText(RELATIVE_AADHAAR)).toBeVisible();
  await panel.getByRole('button', { name: 'Hide' }).click();
  await expect(page.locator('body')).not.toContainText(RELATIVE_AADHAAR);
  expect(await page.content()).not.toContain(RELATIVE_AADHAAR);
  await logout(page);

  // The reveal is in the audit log with its reason, never with the number.
  await loginAs(page, E2E.md1);
  await page.goto('/admin/audit?action=kyc.revealed');
  const row = page.locator('tr', { hasText: 'Bank asked to confirm the KYC record' }).first();
  await expect(row).toContainText('Kavya Compliance');
  expect(await page.content()).not.toContain(RELATIVE_AADHAAR);
});

test('MD imports a sheet; the Customer 360 matches it to the paisa and exports it to Excel', async ({ page }) => {
  test.setTimeout(240_000);
  const { tag, ...opts } = sheet();
  const bytes = await importSheet(tag, opts);
  // The sheet's third customer has three loans: two Gold, one Unsecured.
  const customer = sheetCustomers(tag, opts).find((c) => c.cid === `CID${opts.firstCid + 2}`)!;
  await loginAs(page, E2E.md1);
  await page.goto('/admin/import');
  await page.getByLabel('Excel (.xlsx) or CSV file').setInputFiles({ name: 'STAGE2 JOURNEY.xlsx', mimeType: XLSX_MIME, buffer: bytes });
  await page.getByRole('button', { name: 'Upload and read' }).click();
  await page.waitForURL(/\/admin\/import\/[0-9a-f-]{36}$/);

  // Map, check, resolve the unknown staff name, accept, commit.
  await page.getByLabel('Balances as of').fill('2026-11-27');
  // Minor 8: the sheet has no branch column, so the branch is chosen (never assumed).
  await page.getByLabel('Branch for customers without a branch').selectOption('HO');
  await page.getByRole('button', { name: 'Confirm mapping' }).click();
  await expect(page.getByText('Mapping confirmed. Run the checks next.')).toBeVisible();
  await page.getByRole('button', { name: 'Run the checks' }).click();
  await expect(page.getByText(/subtotals match to the paisa/)).toBeVisible({ timeout: 90_000 });
  const issues = page.locator('table').filter({ hasText: 'Staff name not known' });
  await issues.locator('summary', { hasText: /^Decide/ }).first().click();
  await page.getByLabel('This name means a staff member').check();
  await page.getByLabel('Staff member', { exact: true }).selectOption({ label: 'Dheepak Collector' });
  await page.getByRole('button', { name: 'Save decision' }).click();
  await expect(page.getByText(/Linked to Dheepak Collector/)).toBeVisible();
  await page.getByRole('button', { name: 'Accept the report' }).click();
  await page.getByRole('button', { name: 'Yes, accept: nothing blocking is left' }).click();
  await page.getByRole('button', { name: 'Commit the import' }).click();
  await page.getByRole('button', { name: /Yes, create 3 customers and 6 loans/ }).click();
  await expect(page.getByText(/every customer’s total in the database matches the sheet to the paisa/)).toBeVisible({ timeout: 90_000 });

  await check360(page, customer);
});

async function check360(page: Page, c: SheetCustomer) {
  const byType = (type: string) => c.loans.filter((l) => (l.type ?? 'GOLD') === type);
  const due = (loans: SheetCustomer['loans']) => loans.reduce((a, l) => a + toPaise(l.pendingPrincipal) + toPaise(l.pendingInt), 0n);
  const principal = (loans: SheetCustomer['loans']) => loans.reduce((a, l) => a + toPaise(l.pendingPrincipal), 0n);
  const gold = byType('GOLD');
  const unsecured = byType('UNSECURED');
  expect([gold.length, unsecured.length]).toEqual([2, 1]);

  await page.goto(`/customers/${c.cid}`);
  await expect(page.getByRole('heading', { level: 1, name: c.name })).toBeVisible();
  // Imported: badge, risk flags, Aadhaar unverified (a sheet is not a verified QR), CID kept.
  await expect(page.getByText('Imported', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Imported, not yet checked').first()).toBeVisible();
  await expect(page.getByText('Aadhaar not verified').first()).toBeVisible();
  await expect(page.getByText(rupees(principal(c.loans))).first()).toBeVisible();

  // 3a added a main-menu "Loans" link: the Customer 360's own tab is meant here.
  await page.getByRole('navigation', { name: 'Customer sections' }).getByRole('link', { name: 'Loans', exact: true }).click();
  const split = page.getByRole('table', { name: /Loans by type/ });
  await expect(split.getByRole('row', { name: /^Gold/ })).toContainText(rupees(due(gold)));
  await expect(split.getByRole('row', { name: /^Unsecured/ })).toContainText(rupees(due(unsecured)));
  await expect(split.getByRole('row', { name: /^Bike/ })).toContainText('0');
  await expect(split.getByRole('row', { name: /^Total 3/ })).toContainText(rupees(due(c.loans)));
  const grouped = page.getByRole('table', { name: /Loans grouped by type/ });
  await expect(grouped.getByRole('row', { name: /Gold subtotal/ })).toContainText(rupees(due(gold)));
  await expect(grouped.getByRole('row', { name: /Unsecured subtotal/ })).toContainText(rupees(due(unsecured)));
  await expect(grouped.getByRole('row', { name: /Grand total/ })).toContainText(rupees(due(c.loans)));
  for (const l of c.loans) await expect(grouped.locator('tr', { hasText: l.subHead }).first()).toContainText(rupees(toPaise(l.pendingPrincipal)));

  // Imported loans keep what the old sheet said; the timeline says where the customer came from.
  const first = c.loans[0]!;
  await page.getByRole('button', { name: `Show details for ${first.subHead}` }).click();
  await expect(grouped.getByText('As written on the old sheet')).toBeVisible();
  await expect(grouped.getByText('MURUGAN J').first()).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download Excel' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(new RegExp(`^loans-${c.cid}-\\d{4}-\\d{2}-\\d{2}\\.xlsx$`));
  const xlsx = readFileSync((await file.path())!);
  expect([...xlsx.subarray(0, 2)]).toEqual([0x50, 0x4b]);

  await page.getByRole('link', { name: 'Timeline', exact: true }).click();
  await expect(page.getByText(/3 loans from sheet “MASTER”, row \d+/)).toBeVisible();
}

test('the imported customer: front desk can verify the Aadhaar QR; Compliance marks the record as checked (I7)', async ({ page }) => {
  const cid = `CID${sheet().firstCid + 2}`;
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${cid}`);
  await expect(page.getByRole('button', { name: 'Verify with Aadhaar QR' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark as checked' })).toHaveCount(0);
  await logout(page);

  await loginAs(page, E2E.compliance);
  await page.goto(`/customers/${cid}`);
  await expect(page.getByText('Imported, not yet checked').first()).toBeVisible();
  await page.getByRole('button', { name: 'Mark as checked' }).click();
  await page.getByLabel('What did you check?').fill('Old ledger and the ID copies on file');
  await page.getByRole('button', { name: 'Mark as checked' }).click();
  await expect(page.getByText('Marked as checked.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Imported, not yet checked')).toHaveCount(0);
  await expect(page.getByText('Checked by Compliance after import.')).toBeVisible();
  await expect(page.getByText('Aadhaar not verified').first()).toBeVisible();
});
