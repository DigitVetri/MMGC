// Stage 3b track D (plan §3 D; PDF §7.5): an MD sets the purchase deductions (each line a % or a fixed amount, nothing
// preselected) → Operations finds the seller by CID, picks the freshly appraised gold, sees the figures line by line
// (value at today's approved rate − each deduction = net) and starts the purchase → the consent form is printed, the
// signed form photographed; the photographer cannot confirm it → the OH confirms and sends it for approval → the MD
// approves on the one-screen summary → Accounts 1 prepares the payout (service: the shared payout screen's prepare action
// is 3a's and sends LOAN_DISBURSAL until H fixes it) → Accounts 2 checks and pays on the screen → the gold is in stock.
// Deduction figures are samples, not MMGC's rules.
import { expect, test } from '@playwright/test';
import { and, desc, eq, goldLots, goldPurchases, payouts, requests, settings } from '@mmgc/db';
import { formatINR } from '@mmgc/domain';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { PNG, openRequestPanel } from './stage3a-journey-flow';
import { purchaseDb, seedAppraisal, seedPurchaseWorld, seedSeller, type PurchaseWorld } from './purchase-seed';
import { seedStage3bSettings } from './stage3b-seed';

test.describe.configure({ mode: 'serial' });

const { db, pool } = purchaseDb();
let w: PurchaseWorld;
let seller: { customerId: string; cid: string; name: string };
let purchaseId: string;
test.beforeAll(async () => {
  w = await seedPurchaseWorld(db);
  seller = await seedSeller(db, w);
  await seedAppraisal(db, w, seller.customerId);
});
test.afterAll(async () => {
  await seedStage3bSettings(db); // back to the shared TEST values for other specs
  await pool.end();
});

const rs = (paise: bigint) => formatINR(paise, { paise: 'always' });

test('an MD sets the purchase deductions: each line a % of the value or a fixed amount, saved and audited', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/settings');
  const section = page.getByTestId('purchase-settings');
  const form = section.getByRole('form', { name: 'Deductions', exact: true });
  await expect(form).toBeVisible();
  const line = async (name: string, kind: '% of the value' | 'Fixed ₹', value: string) => {
    const group = form.getByRole('group', { name, exact: true });
    await group.getByLabel(kind, { exact: true }).check();
    await group.getByLabel(`${name} — percent or ₹ amount`).fill(value);
  };
  await line('Stone / non-gold weight', '% of the value', '0');
  await line('Purity adjustment', '% of the value', '0');
  await line('Melting loss', '% of the value', '1');
  await line('Testing charge', 'Fixed ₹', '200');
  await form.getByLabel('Reason for this change').fill('E2E sample deductions');
  await form.getByRole('button', { name: 'Save' }).click();
  // The saved version re-renders the form (its key is the version), so the saved value is read back from the table.
  const latest = async () => (await db.select().from(settings).where(eq(settings.key, 'purchase.deductions')).orderBy(desc(settings.version)).limit(1))[0]!.value;
  await expect.poll(latest).toEqual({
    STONE_WEIGHT: { kind: 'PERCENT_OF_VALUE', bps: 0 }, PURITY_ADJUSTMENT: { kind: 'PERCENT_OF_VALUE', bps: 0 },
    MELTING_LOSS: { kind: 'PERCENT_OF_VALUE', bps: 100 }, TESTING_CHARGE: { kind: 'FIXED', paise: '20000' },
  });
  await expect(section.getByRole('group', { name: 'Melting loss', exact: true }).getByLabel('% of the value', { exact: true })).toBeChecked();
  await logout(page);
});

test('Operations buys the freshly appraised gold: figures line by line, start, signed consent photographed', async ({ page }) => {
  // 10 g of 916 at today's approved rate R a gram: value = 10 × R; melting loss 1 % of it; testing ₹200; net = value − both.
  const value = w.ratePaisePerGram * 10n;
  const melting = value / 100n; // R is whole paise a gram, so 10 × R ÷ 100 = R ÷ 10 — exact for every rate in paise ending in 0
  const net = value - melting - 20_000n;
  await loginAs(page, E2E.operations);
  await page.goto('/purchases');
  await page.getByRole('link', { name: 'Buy gold' }).first().click();
  await page.getByLabel('Customer ID (CID)').fill(seller.cid.toLowerCase());
  await page.getByRole('button', { name: 'Find customer' }).click();
  await expect(page.getByText(seller.name)).toBeVisible();
  await expect(page.getByText('No open gold loan.')).toBeVisible();
  await page.getByRole('region', { name: 'Freshly appraised gold' }).getByRole('link', { name: 'Check the figures' }).first().click();
  await expect(page.getByText('Gold value (at the approved rate of')).toBeVisible();
  await expect(page.getByText('− Melting loss (1% of the value)')).toBeVisible();
  await expect(page.getByText('− Testing charge (Fixed amount)')).toBeVisible();
  await expect(page.getByText(rs(value), { exact: true })).toBeVisible();
  await expect(page.getByText(rs(net), { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start the purchase' }).click();
  await page.waitForURL(/\/purchases\/[0-9a-f-]{36}$/);
  purchaseId = page.url().split('/').pop()!;
  const [p] = await db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId));
  expect(p).toMatchObject({ status: 'DRAFT', customerId: seller.customerId, goldValuePaise: value, deductionsPaise: melting + 20_000n, netPayablePaise: net });
  await expect(page.getByText('Waiting for the signed consent').first()).toBeVisible();

  // The consent form to print: made right after the start (or now, on demand).
  const prepare = page.getByRole('button', { name: 'Prepare the consent form now' });
  if (await prepare.isVisible()) {
    await prepare.click();
    await expect(page.getByText('The consent form is ready.')).toBeVisible();
    await page.reload();
  }
  await expect(page.getByRole('link', { name: 'Consent form to print' })).toBeVisible();

  // The signed form, photographed: the photographer is never the one who confirms it.
  await page.getByLabel('Photograph the signed form').setInputFiles({ name: 'signed.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('button', { name: 'Upload the photo' }).click();
  await expect(page.getByText('You photographed this form, so another person must confirm it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm the signed consent' })).toHaveCount(0);
  await expect(page.getByText('Consent waiting for a second person').first()).toBeVisible();
  await logout(page);
});

test('the OH confirms the consent and sends it; the MD approves on the summary; Accounts pay; the gold is in stock', async ({ page }) => {
  await loginAs(page, E2E.oh);
  await page.goto(`/purchases/${purchaseId}`);
  await page.getByRole('button', { name: 'Confirm the signed consent' }).click();
  await page.getByRole('button', { name: 'Yes, it is signed' }).click();
  await expect(page.getByText('Ready to send for approval').first()).toBeVisible();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByText(/Sent for approval as REQ\d+/).first()).toBeVisible();
  const [p] = await db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId));
  const [req] = await db.select().from(requests).where(and(eq(requests.id, p!.requestId!), eq(requests.type, 'GOLD_PURCHASE')));
  await logout(page);

  await loginAs(page, E2E.md1);
  const panel = await openRequestPanel(page, req!.id, req!.ref);
  const summary = panel.getByRole('region', { name: `Gold purchase ${p!.ref}` });
  await expect(summary.getByText(seller.name)).toBeVisible();
  await expect(summary.getByText(/1\. Chain — 10(\.000)? g net/)).toBeVisible();
  await expect(summary.getByText(rs(p!.netPayablePaise), { exact: true })).toBeVisible();
  await expect(summary.getByText(/Consent photographed by Arun Operations, confirmed by Gopal OH/)).toBeVisible();
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/Prepare payout · Waiting for Accounts/)).toBeVisible();
  await logout(page);

  // H: Accounts 1 prepares on the real payout screen (the prepare action sends the request type's purpose, GOLD_PURCHASE).
  await loginAs(page, E2E.accounts1);
  await page.goto(`/accounts/payouts?open=${req!.id}`);
  const prep = page.getByRole('dialog');
  await expect(prep.getByRole('heading', { name: 'Prepare the payout' })).toBeVisible();
  await prep.getByLabel('Bank transfer', { exact: true }).check();
  const source = prep.getByLabel('Paid from');
  await source.selectOption((await source.locator('option', { hasText: 'Purchase current account' }).getAttribute('value'))!);
  const utr = `UTR${String(Date.now()).slice(-9)}`;
  await prep.getByLabel('UTR / UPI reference').fill(utr);
  await prep.getByLabel('Payment proof').setInputFiles({ name: 'utr.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from(utr)]) });
  await expect(prep.getByText('✓ utr.png')).toBeVisible();
  await prep.getByRole('button', { name: 'Prepare payout' }).click();
  await expect(page.getByText(`Payout for ${req!.ref} prepared.`, { exact: false })).toBeVisible();
  const [prepared] = await db.select().from(payouts).where(and(eq(payouts.requestId, req!.id), eq(payouts.status, 'PREPARED')));
  expect(prepared).toMatchObject({ purpose: 'GOLD_PURCHASE' });
  await logout(page);

  await loginAs(page, E2E.accounts2);
  await page.goto(`/accounts/payouts?open=${prepared!.id}`);
  await page.getByRole('dialog').getByRole('button', { name: 'Check and pay' }).click();
  await page.getByRole('button', { name: /^Yes — pay ₹/ }).click();
  await page.waitForURL(/paid=1/);
  const [done] = await db.select().from(goldPurchases).where(eq(goldPurchases.id, purchaseId));
  expect(done).toMatchObject({ status: 'COMPLETED' });
  const [lot] = await db.select().from(goldLots).where(eq(goldLots.id, done!.lotId!));
  expect(lot).toMatchObject({ ownerKind: 'STOCK', status: 'FOR_SALE', referenceNetMg: 10_000 });
  await logout(page);

  // Operations: the purchase is completed; the stock list (MD / OH / Accounts) shows the lot at its cost.
  await loginAs(page, E2E.operations);
  await page.goto(`/purchases/${purchaseId}`);
  await expect(page.getByText('Completed — in stock').first()).toBeVisible();
  await expect(page.getByText('Paid out; the gold is in stock')).toBeVisible();
  await logout(page);
  await loginAs(page, E2E.oh);
  await page.goto('/stock');
  await expect(page.getByRole('heading', { level: 1, name: 'Stock' })).toBeVisible();
  const row = page.locator('tr', { hasText: lot!.lotNo });
  await expect(row.getByText(done!.ref)).toBeVisible();
  // PRICE_REDUCTION (TEST setting): stock at what was paid.
  await expect(row.getByText(rs(done!.netPayablePaise), { exact: true })).toBeVisible();
  await logout(page);
});
