// Stage 3b track E (plan §3 E): an MD saves an EMI scheme (every choice required) → Operations books a bike loan with
// its vehicle record and insurance → the OH approves (one-screen summary) → two Accounts people pay it out → the
// schedule and vehicle show on the loan page; a loan with a late EMI shows its late charge, the overdue list, and the
// foreclosure quote (printed through the outbox). The paid EMI of the late loan is seeded (emi-seed.ts); the counter
// payment itself is covered by the payments journey. Scheme figures are samples, not MMGC's rules.
import { expect, test } from '@playwright/test';
import { and, desc, eq, loans, payouts, requests, schemes } from '@mmgc/db';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { PNG, openRequestPanel } from './stage3a-journey-flow';
import { emiDb, seedEmi, type EmiSeed } from './emi-seed';

test.describe.configure({ mode: 'serial' });

const { db, pool } = emiDb();
let seed: EmiSeed;
const run = String(Date.now()).slice(-5);
test.beforeAll(async () => { seed = await seedEmi(db); });
test.afterAll(async () => { await pool.end(); });

test('an MD saves an EMI bike scheme: nothing preselected, every rule required, a sample schedule', async ({ page }) => {
  await loginAs(page, E2E.md1);
  await page.goto('/admin/schemes?open=new');
  const form = page.getByRole('dialog', { name: 'Add scheme' });
  await form.getByLabel('Concern').selectOption({ label: 'GRC' });
  await form.getByLabel('Loan type').selectOption('BIKE');
  await expect(form.getByTestId('emi-scheme-section')).toBeVisible();
  for (const r of await form.getByRole('radio').all()) await expect(r).not.toBeChecked();
  await form.getByRole('button', { name: 'Create scheme' }).click();
  await expect(form.getByRole('group', { name: 'EMI day' }).getByRole('alert')).toHaveText('Choose one');

  const pick = (group: string, option: string) => form.getByRole('group', { name: group, exact: true }).getByLabel(option, { exact: true }).check();
  await form.getByLabel('Code').fill(`EB${run}`);
  await form.getByLabel('Name').fill(`Bike ${run}`);
  await form.getByLabel('Interest rate (%)').fill('12');
  await pick('The rate is', 'Per year');
  await form.getByLabel('Shortest tenure (months)').fill('3');
  await form.getByLabel('Longest tenure (months)').fill('36');
  await form.getByLabel('Largest loan (₹)').fill('5,00,000');
  await pick('EMI day', "The loan's day each month");
  await pick('First EMI', 'One month after the loan');
  await pick('Interest before the first EMI month', 'Not charged');
  await pick('Round amounts to', 'The nearest paisa');
  await pick('An exact half', 'Goes up');
  await pick('The rounding difference goes on', 'The last EMI');
  await pick('Late charge', 'A fixed amount per late EMI');
  await form.getByLabel('Late charge per late EMI (₹)').fill('500');
  await form.getByLabel('Grace days').fill('3');
  await pick('Bounce charge', 'No bounce charge');
  await form.getByLabel('Allowed after this many EMIs are paid').fill('0');
  await pick('Foreclosure charge', 'A percentage of what is still owed');
  await form.getByLabel('Foreclosure charge (% of the principal still to repay)').fill('2');
  await pick('Interest charged when closing early', 'Up to the next EMI date');
  await form.getByLabel('Paid 1st').selectOption('FEES');
  await form.getByLabel('Paid 2nd').selectOption('INTEREST');
  await form.getByLabel('Paid 3rd').selectOption('PRINCIPAL');
  // ₹1,00,000 at 12% a year (1% a month) for 12 months: EMI ₹8,884.88 (engine worked example).
  await expect(form.getByText(/EMI ₹8,884\.88, total interest/)).toBeVisible();
  await form.getByRole('button', { name: 'Create scheme' }).click();
  await page.waitForURL(/open=[0-9a-f-]{36}/);
  const [s] = await db.select().from(schemes).where(eq(schemes.code, `EB${run}`));
  expect(s).toMatchObject({ loanType: 'BIKE', active: true });
  await logout(page);
});

test('Operations books a bike loan with its vehicle; the OH approves; two Accounts people pay it out; the schedule shows', async ({ page }) => {
  await loginAs(page, E2E.operations);
  // Final review P-M8: the CID is posted, never put in the URL; the page opens at ?customer=<id>.
  await page.goto('/loans/new/emi');
  await page.getByLabel('Customer ID (CID)').fill(seed.cid);
  await page.getByRole('button', { name: 'Find customer' }).click();
  await page.waitForURL(`**/loans/new/emi?customer=${seed.customerId}`);
  expect(page.url()).not.toContain(seed.cid);
  await expect(page.getByText('Murugan Bike')).toBeVisible();
  await page.getByRole('radio', { name: 'Bike loan' }).check();
  await page.getByLabel('Scheme').selectOption({ label: `EB${run} · Bike ${run} (GRC)` });
  await page.getByLabel('Loan amount (₹)').fill('50,000');
  await page.getByLabel('Tenure (months)').fill('12');
  // ₹50,000 at 1% a month for 12 months: 50,000 × 0.01 × 1.01^12 ÷ (1.01^12 − 1) = ₹4,442.44.
  await expect(page.getByText(/EMI ₹4,442\.44 a month/)).toBeVisible();
  // Product owner, 3 Dec 2026: automatic bank debit is optional and offered prominently; no cheques.
  const howToPay = page.getByRole('region', { name: 'How the customer pays the EMIs' });
  await expect(howToPay.getByText('Automatic bank debit (optional):')).toBeVisible();
  await expect(howToPay.getByText('Cheques and post-dated cheques are not accepted.')).toBeVisible();
  await page.getByLabel('Registration number').fill(`TN 38 ZX ${run}`);
  await page.getByLabel('Year made').fill('2025');
  await page.getByLabel('Make').fill('TVS');
  await page.getByLabel('Model').fill('Apache');
  await page.getByLabel('Chassis number').fill(`MD634KE${run}A1234`);
  await page.getByLabel('Engine number').fill(`OE4KE${run}`);
  await page.getByLabel('Insurance document').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText(/Request \S+ sent for approval\./)).toBeVisible();
  const [req] = await db.select().from(requests).where(and(eq(requests.customerId, seed.customerId), eq(requests.type, 'EMI_LOAN'), eq(requests.status, 'PENDING')))
    .orderBy(desc(requests.raisedAt)).limit(1);
  await logout(page);

  await loginAs(page, E2E.oh);
  const panel = await openRequestPanel(page, req!.id, req!.ref);
  const summary = panel.getByTestId('emi-loan-summary');
  await expect(summary.getByText('Bike loan')).toBeVisible();
  await expect(summary.getByText(/₹4,442\.44 a month/)).toBeVisible();
  await expect(summary.getByText(new RegExp(`TN38ZX${run}`))).toBeVisible();
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await panel.getByRole('button', { name: 'Yes, approve' }).click();
  await expect(panel.getByText(/Prepare payout · Waiting for Accounts/)).toBeVisible();
  await logout(page);

  await loginAs(page, E2E.accounts1);
  await page.goto(`/accounts/payouts?open=${req!.id}`);
  const prep = page.getByRole('dialog');
  await expect(prep.getByRole('heading', { name: 'Prepare the payout' })).toBeVisible();
  await prep.getByLabel('Bank transfer', { exact: true }).check();
  const source = prep.getByLabel('Paid from');
  await source.selectOption((await source.locator('option', { hasText: 'EMI current account' }).getAttribute('value'))!);
  await prep.getByLabel('UTR / UPI reference').fill(`UTR${run}0042`);
  await prep.getByLabel('Payment proof').setInputFiles({ name: 'utr.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from(run)]) });
  await expect(prep.getByText('✓ utr.png')).toBeVisible();
  await prep.getByRole('button', { name: 'Prepare payout' }).click();
  await expect(page.getByText(`Payout for ${req!.ref} prepared.`, { exact: false })).toBeVisible();
  const [prepared] = await db.select().from(payouts).where(and(eq(payouts.requestId, req!.id), eq(payouts.status, 'PREPARED')));
  await logout(page);

  await loginAs(page, E2E.accounts2);
  await page.goto(`/accounts/payouts?open=${prepared!.id}`);
  await page.getByRole('dialog').getByRole('button', { name: 'Check and pay' }).click();
  await page.getByRole('button', { name: /^Yes — pay ₹50,000/ }).click();
  await page.waitForURL(/paid=1/);
  const [loan] = await db.select().from(loans).where(and(eq(loans.customerId, seed.customerId), eq(loans.principalPaise, 5_000_000n))).orderBy(desc(loans.createdAt)).limit(1);
  expect(loan).toMatchObject({ type: 'BIKE', status: 'OPEN', source: 'NATIVE' });
  await page.goto(`/loans/${loan!.id}`);
  const schedule = page.getByTestId('emi-schedule');
  await expect(schedule.getByRole('heading', { name: 'EMI schedule' })).toBeVisible();
  await expect(schedule.locator('table tbody tr')).toHaveCount(12);
  await expect(schedule.getByText('Not due yet').first()).toBeVisible();
  await expect(page.getByTestId('vehicle-section').getByText(`TN38ZX${run}`)).toBeVisible();
  await expect(schedule.getByTestId('emi-repayment-note').getByText('Automatic bank debit (optional):')).toBeVisible();
  await expect(page.getByTestId('emi-foreclosure').getByText('To close today')).toBeVisible();
  await logout(page);
});

test('a late EMI shows its late charge; the overdue list; the vehicle status; the foreclosure quote is printed', async ({ page }) => {
  await loginAs(page, E2E.operations);
  await page.goto(`/loans/${seed.pastLoanId}`);
  const schedule = page.getByTestId('emi-schedule');
  await expect(schedule.locator('table tbody tr').first().getByText('Paid')).toBeVisible();
  await expect(schedule.getByText('Overdue').first()).toBeVisible();
  // The foreclosure quote (inside the same section) explains the same late charge: look in the dues explanation only.
  const duesExplain = schedule.locator('details').filter({ hasText: 'How this is worked out' });
  await duesExplain.getByText('How this is worked out').click();
  await expect(duesExplain.getByText(/Late charge ₹500 for EMI 2: not paid within 3 grace day\(s\)/)).toBeVisible();
  const fc = page.getByTestId('emi-foreclosure');
  await fc.getByText('How the quote is worked out').click();
  await expect(fc.getByText(/Foreclosure charge 2% of ₹/)).toBeVisible();
  await fc.getByRole('button', { name: 'Print the quote' }).click();
  await expect(fc.getByText(/The quote is being prepared/)).toBeVisible();

  const vehicle = page.getByTestId('vehicle-section');
  await vehicle.getByLabel('Status').selectOption('PARKED');
  await vehicle.getByLabel('Why it changes').fill('Customer travelling; parked at the branch');
  await vehicle.getByRole('button', { name: 'Save the status' }).click();
  await expect(vehicle.getByText('Say where the vehicle is kept')).toBeVisible();
  await vehicle.getByLabel('Where it is kept', { exact: true }).fill('Branch yard');
  await vehicle.getByRole('button', { name: 'Save the status' }).click();
  // The status badge (the status select also lists "Parked with us" as an option).
  await expect(vehicle.locator('span').filter({ hasText: /^Parked with us$/ })).toBeVisible();

  await page.goto('/loans/emi-overdue');
  await expect(page.getByRole('heading', { level: 1, name: 'EMI overdue' })).toBeVisible();
  await expect(page.getByText(seed.pastSubHead).first()).toBeVisible();
  await logout(page);
});
