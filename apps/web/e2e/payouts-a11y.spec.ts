// Owner: 3a track D. Payout and ledger screens with their side panels open: no serious/critical axe violations.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { e2eDb, seedPosting, seedPreparedByAccounts1, seedRequestAtPrepare, seedWorld } from './payouts-seed';

const { db, pool } = e2eDb();
test.afterAll(async () => { await pool.end(); });

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} (${v.nodes.length})`);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`payouts and ledger, ${theme}`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test('ledger with a posting open', async ({ page }) => {
      const id = await seedPosting(db, 'E2E a11y posting');
      await page.goto(`/accounts/ledger?open=${id}`);
      await expect(page.getByRole('dialog')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    });
    test.describe('as Accounts', () => {
      test.use({ storageState: 'e2e/.auth/viewAccounts.json' });
      test('payouts with a payout to check open', async ({ page }) => {
        const r = await seedPreparedByAccounts1(db, await seedWorld(db));
        await page.goto(`/accounts/payouts?open=${r.payoutId}`);
        await expect(page.getByRole('dialog').getByRole('heading', { name: 'Check the payout' })).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
        expect(await seriousViolations(page)).toEqual([]);
      });
      test('payouts with a request to prepare open', async ({ page }) => {
        const r = await seedRequestAtPrepare(db, await seedWorld(db));
        await page.goto(`/accounts/payouts?open=${r.requestId}`);
        await expect(page.getByRole('dialog').getByRole('button', { name: 'Prepare payout' })).toBeVisible();
        expect(await seriousViolations(page)).toEqual([]);
      });
    });
  });
}
