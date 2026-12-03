// Final review P-I11: the 3b counter screens never show another branch's loan, nor a loan to someone without the
// permission. Operations of branch B2 and Accounts (no closing / part-release / top-up / renewal / purchase permission)
// open a loan of branch HO: the page says it is not available, and neither the customer's name nor the loan number
// appears. /purchases/new is refused for Accounts, /stock for Operations (stock.view is MD / OH / Accounts).
import { expect, test, type Page } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs, logout } from './helpers';
import { e2eDb } from './payouts-seed';
import { seedServicingLoan, type ServicingLoanSeed } from './part-release-closing-seed';

let s: ServicingLoanSeed;
test.beforeAll(async () => {
  const db = e2eDb();
  try {
    s = await seedServicingLoan(db.db);
  } finally {
    await db.pool.end();
  }
});

async function hidden(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByText(s.customerName)).toHaveCount(0);
  await expect(page.getByText(s.subHead)).toHaveCount(0);
}

const LOAN_SCREENS = (id: string) => [`/loans/${id}/close`, `/loans/${id}/part-release`, `/loans/${id}/top-up`, `/loans/${id}/renew`];

test('another branch’s Operations sees nothing of this branch’s loan on the 3b screens, and no stock list', async ({ page }) => {
  await loginAs(page, E2E.operationsB2);
  for (const path of LOAN_SCREENS(s.loanId)) await hidden(page, path);
  await page.goto('/stock');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: "Stock" })).toHaveCount(0);
  await logout(page);
});

test('Accounts (no counter permission) sees nothing of the loan on the 3b screens, and cannot start a purchase', async ({ page }) => {
  await loginAs(page, E2E.accounts1);
  for (const path of LOAN_SCREENS(s.loanId)) await hidden(page, path);
  await page.goto('/purchases/new');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await expect(page.getByLabel('Customer ID (CID)')).toHaveCount(0);
  await logout(page);
});
