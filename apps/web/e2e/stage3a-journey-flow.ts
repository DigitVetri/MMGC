// Stage 3a integration (G): the gold-loan journey through every track's screens, shared by the functional spec and the
// viewport/accessibility matrix spec. Panels are opened by URL (?open=…), so the same steps work on a phone.
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { expect, type Page } from '@playwright/test';
import { and, desc, documents, eq, ledgerEntries, loans, payouts, requests, type Db } from '@mmgc/db';
import { E2E } from './fixtures';
import { loginAs, logout as signOutHere } from './helpers';
import type { JourneySeed } from './stage3a-journey-seed';

// A tiny PNG (1×1) for the jewel photo and the bank payment proof.
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/**
 * A 1×1 PNG whose pixel comes from `seed`, so each run's payment proof is a different file: the same file (by its hash)
 * never evidences two live payouts (money review M-3), and the matrix spec runs the journey once per screen size.
 */
export function uniquePng(seed: string): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const px = createHash('sha256').update(seed).digest().subarray(0, 3);
  const raw = Buffer.from([0, px[0]!, px[1]!, px[2]!, 255]); // filter byte + one RGBA pixel
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Called on each screen of the journey (the matrix spec runs axe and the sideways-scroll check here). */
export type ScreenCheck = (page: Page, screen: string) => Promise<void>;

export async function openRequestPanel(page: Page, requestId: string, ref: string) {
  await page.goto(`/approvals?view=open&open=${requestId}`);
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('heading', { name: new RegExp(ref) })).toBeVisible();
  return panel;
}

/** Sign out from the home page: an open side panel can cover the phone menu button. */
async function logout(page: Page): Promise<void> {
  await page.goto('/');
  await signOutHere(page);
}

export async function goldLoanJourney(page: Page, db: Db, seed: JourneySeed, check: ScreenCheck = async () => {}): Promise<void> {
  const latestRequest = async () =>
    (await db.select().from(requests).where(eq(requests.customerId, seed.customerId)).orderBy(desc(requests.createdAt)).limit(1))[0]!;
  async function decide(requestId: string, ref: string, waitingNext: RegExp) {
    const panel = await openRequestPanel(page, requestId, ref);
    await check(page, 'approvals panel');
    await panel.getByRole('button', { name: 'Approve', exact: true }).click();
    await panel.getByRole('button', { name: 'Yes, approve' }).click();
    await expect(panel.getByText(waitingNext)).toBeVisible();
  }
  // 1. Operations: "What does the customer want?" → Gold loan → the customer by CID → send to the appraiser.
  await loginAs(page, E2E.operations);
  await page.goto('/loans/new');
  await page.getByRole('link', { name: /Gold loan/ }).click();
  await page.getByLabel('Customer ID (CID)').fill(seed.cid);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(`**/loans/new?customer=${seed.customerId}`);
  await check(page, 'journey: appraisal step');
  await page.getByRole('button', { name: 'Send to the appraiser' }).click();
  await expect(page.getByText(/Waiting for an appraiser to take it/)).toBeVisible();
  await logout(page);

  // 2. The appraiser takes it, weighs the jewels (tested purity), adds photos and completes at today's approved rate.
  await loginAs(page, E2E.appraiser);
  await page.goto('/appraisals');
  await page.getByRole('button', { name: `Take the appraisal of ${seed.cid}` }).click();
  await page.waitForURL('**/appraisals/*');
  await page.getByLabel('Description').fill('Rope chain');
  await page.getByLabel('Category').selectOption('CHAIN');
  await page.getByLabel('Gross weight (g)').fill('20.500');
  await page.getByLabel('Stone weight (g)').fill('0.500');
  await page.getByLabel('Test method').selectOption('XRF');
  await page.getByLabel('Tested purity').fill('916');
  await page.getByLabel('Value at purity').selectOption('916');
  await page.getByRole('button', { name: 'Add jewel' }).click();
  await expect(page.getByText('Jewel added.')).toBeVisible();
  await page.getByLabel('Add photo of jewel 1').setInputFiles({ name: 'chain.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('Photo added.')).toBeVisible();
  await check(page, 'appraisal workbench');
  await page.getByRole('button', { name: 'Complete appraisal' }).click();
  await page.getByRole('button', { name: /Yes, value at today/ }).click();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  await logout(page);

  // 3. Operations picks the scheme (the recommendation is overridden once, with a reason), an amount within the
  //    eligible amount, the documents, and submits.
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/new?customer=${seed.customerId}`);
  await page.getByRole('link', { name: 'Use this appraisal' }).first().click();
  await page.waitForURL('**/loans/new?appraisal=*');
  // Deterministic (seedJourney pins appraisal.bestFitRule): the larger scheme is recommended, so the other needs a reason.
  await expect(page.getByText('Recommended because it gives the largest eligible amount.')).toBeVisible();
  await page.getByRole('radio', { name: new RegExp(seed.schemeLow.name) }).check();
  const reason = page.getByLabel('Why this scheme and not the recommended one?');
  await expect(reason).toBeVisible();
  await reason.fill('The customer wants the smaller amount of this scheme');
  await page.getByRole('button', { name: 'Continue' }).click();
  const amount = page.getByLabel('Loan amount (₹)');
  await amount.fill('90,000'); // more than the ₹80,000 this scheme lends on 20 g
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('This is more than the gold is eligible for under the chosen scheme.')).toBeVisible();
  await amount.fill('60,000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Check and submit' })).toBeVisible();
  await check(page, 'journey: review');
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await page.getByRole('button', { name: 'Yes, submit for ₹60,000' }).click();
  await page.waitForURL('**/loans/new?request=*');
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();
  const req = await latestRequest();
  // Operations raised it and may not decide it.
  await page.goto('/approvals?view=open');
  await expect(page.getByText(req.ref, { exact: true })).toBeVisible();
  await logout(page);

  // 4. The chain: the appraiser of record may not check their own appraisal — the OH does the appraiser check, and a
  //    different person (the MD, holding the OH approval) approves.
  await loginAs(page, E2E.appraiser);
  const own = await openRequestPanel(page, req.id, req.ref);
  await expect(own.getByText(/You cannot decide this step/)).toBeVisible();
  await logout(page);
  await loginAs(page, E2E.oh);
  // I3: the one-screen summary names the scheme, marks the override, and shows the gold and the LTV at the amount.
  const summary = await openRequestPanel(page, req.id, req.ref);
  await expect(summary.getByText(new RegExp(`${seed.schemeLow.name} \\(version 1\\)`))).toBeVisible();
  await expect(summary.getByText('Not the recommended scheme')).toBeVisible();
  await expect(summary.getByText('LTV at this amount')).toBeVisible();
  await expect(summary.getByText(/^\d+(\.\d+)?% \(scheme maximum 75%\)$/)).toBeVisible(); // ₹60,000 on the gold's metal value
  await decide(req.id, req.ref, /OH approval · Waiting for/);
  const ohAgain = await openRequestPanel(page, req.id, req.ref);
  await expect(ohAgain.getByText(/You cannot decide this step/)).toBeVisible(); // checked it, so may not also approve
  await logout(page);
  await loginAs(page, E2E.md1);
  await decide(req.id, req.ref, /Prepare payout · Waiting for Accounts/);
  await logout(page);

  // 5. Accounts prepares a BANK payout with the proof (cash is blocked at this amount); a different person checks.
  await loginAs(page, E2E.accounts1);
  await page.goto(`/accounts/payouts?open=${req.id}`);
  const prep = page.getByRole('dialog');
  await expect(prep.getByRole('heading', { name: 'Prepare the payout' })).toBeVisible();
  await expect(prep.getByLabel('Cash', { exact: true })).toBeDisabled();
  await expect(prep.getByText(/Cash is not allowed for ₹60,000/)).toBeVisible();
  await prep.getByLabel('Bank transfer', { exact: true }).check();
  const source = prep.getByLabel('Paid from');
  await source.selectOption((await source.locator('option', { hasText: 'Journey current account' }).getAttribute('value'))!);
  await expect(prep.getByLabel('Customer\'s bank account')).toHaveValue(/.+/); // the customer's vault account (last 4 only)
  await prep.getByLabel('UTR / UPI reference').fill(`UTR${seed.run}0001`);
  await prep.getByLabel('Payment proof').setInputFiles({ name: 'utr.png', mimeType: 'image/png', buffer: uniquePng(`proof:${seed.run}`) });
  await expect(prep.getByText('✓ utr.png')).toBeVisible();
  await check(page, 'payout to prepare');
  await prep.getByRole('button', { name: 'Prepare payout' }).click();
  await expect(page.getByText(`Payout for ${req.ref} prepared.`, { exact: false })).toBeVisible();
  // The preparer cannot check their own payout.
  const [prepared] = await db.select().from(payouts).where(and(eq(payouts.requestId, req.id), eq(payouts.status, 'PREPARED')));
  await page.goto(`/accounts/payouts?open=${prepared!.id}`);
  await expect(page.getByRole('dialog').getByText('You prepared this payout, so you cannot check it.')).toBeVisible();
  await check(page, 'payout to check (preparer)');
  await logout(page);

  await loginAs(page, E2E.accounts2);
  await page.goto(`/accounts/payouts?open=${prepared!.id}`);
  await check(page, 'payout to check');
  await page.getByRole('dialog').getByRole('button', { name: 'Check and pay' }).click();
  await page.getByRole('button', { name: /^Yes — pay ₹60,000/ }).click();
  await expect(page.getByText(/Loan \S+ is booked; its gold is lot LOT\d+\./)).toBeVisible();

  // 6. The booked loan: PDFs filed (agreement, appraisal slip, receipt), the balance and its explanation.
  const [loan] = await db.select().from(loans).where(eq(loans.customerId, seed.customerId));
  expect(loan).toMatchObject({ source: 'NATIVE', principalPaise: 6_000_000n, schemeId: seed.schemeLow.id });
  const docs = await db.select({ type: documents.type }).from(documents).where(eq(documents.loanId, loan!.id));
  expect(docs.map((d) => d.type).sort()).toEqual(['APPRAISAL_SLIP', 'LOAN_AGREEMENT', 'PAYOUT_RECEIPT']);
  await page.goto(`/loans/${loan!.id}`);
  await expect(page.getByRole('heading', { name: 'Amount due today' })).toBeVisible();
  // A native loan has no "From the imported sheet" section.
  await expect(page.getByRole('region', { name: 'From the imported sheet' })).toHaveCount(0);
  // M7: the "Total due" figure itself (not just any ₹60,000 on the page, which the principal alone would match).
  const totalDue = page.locator('dt', { hasText: /^Total due$/ }).locator('xpath=following-sibling::dd[1]');
  await expect(totalDue).toHaveText(/^₹6\d,\d{3}(\.\d{2})?$/); // principal + the interest charged so far (scheme minimum days)
  for (const name of ['Loan agreement', 'Appraisal slip', 'Payout receipt']) await expect(page.getByRole('link', { name: `Download ${name}` })).toBeVisible();
  await page.getByRole('button', { name: 'Explain this amount' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('heading', { name: 'How this amount was worked out' })).toBeVisible();
  await check(page, 'loan page: explain this amount');
  await page.keyboard.press('Escape');
  const agreement = await page.request.get(await page.getByRole('link', { name: /Download Loan agreement/ }).getAttribute('href') ?? '');
  expect(agreement.status()).toBe(200);
  expect(agreement.headers()['content-type']).toBe('application/pdf');

  // 7. The ledger: the disbursal posting balances (debits = credits) and the trial balance is balanced.
  const [payout] = await db.select().from(payouts).where(and(eq(payouts.requestId, req.id), eq(payouts.status, 'PAID')));
  const lines = await db.select().from(ledgerEntries).where(eq(ledgerEntries.transactionId, payout!.ledgerTransactionId!));
  const sum = (side: 'DR' | 'CR') => lines.filter((l) => l.side === side).reduce((a, l) => a + l.amountPaise, 0n);
  expect(sum('DR')).toBe(6_000_000n);
  expect(sum('CR')).toBe(6_000_000n);
  await page.goto('/accounts/ledger');
  await expect(page.getByText('Balanced', { exact: true })).toBeVisible();
  await check(page, 'ledger');
  await logout(page);

  // 8. Customer 360: the Loans tab lists the loan (linked to its page); the Documents tab has the PDFs.
  await loginAs(page, E2E.operations);
  await page.goto(`/customers/${seed.cid}?tab=loans`);
  await expect(page.getByRole('link', { name: loan!.subHead })).toHaveAttribute('href', `/loans/${loan!.id}`);
  await check(page, 'Customer 360: loans');
  await page.goto(`/customers/${seed.cid}?tab=documents`);
  await expect(page.getByText('Loan agreement').first()).toBeVisible();
  await logout(page);
}
