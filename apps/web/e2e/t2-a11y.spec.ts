// T2 screens in the viewport matrix (6 sizes): axe in light + dark, no sideways scroll, phone tap targets.
import AxeBuilder from '@axe-core/playwright';
import pg from 'pg';
import { expect, test, type Page } from '@playwright/test';
import { E2E_DATABASE_URL } from './env';

const MATRIX_CID = 'CID9990';
const MATRIX_NAME = 'Matrix Customer';
const MATRIX_DOB = '1970-01-01';

/** One customer for the panel and the duplicate step (inserted directly; idempotent across viewports). */
test.beforeAll(async () => {
  const c = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await c.connect();
  try {
    await c.query(
      `INSERT INTO customers (cid, branch_id, full_name, name_normalised, dob, address, aadhaar_last4, risk_flags)
       SELECT $1, id, $2, lower($2), $3, '1 Test Street, Coimbatore', '4321', ARRAY['AADHAAR_UNVERIFIED'] FROM branches WHERE code = 'HO'
       ON CONFLICT (cid) DO NOTHING`,
      [MATRIX_CID, MATRIX_NAME, MATRIX_DOB],
    );
  } finally {
    await c.end();
  }
});

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

/** Wizard: manual path to step 2, then (optionally) on to the duplicate step with a match. */
async function toDetails(page: Page) {
  await page.goto('/customers/new');
  await page.getByRole('button', { name: 'Enter details manually' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Step 2 of 5: Details' })).toBeVisible();
}
async function toDuplicates(page: Page) {
  await toDetails(page);
  await page.getByLabel('Full name').fill(MATRIX_NAME);
  await page.getByLabel('Date of birth').fill(MATRIX_DOB);
  await page.getByLabel('Address').fill('2 Test Street');
  await page.getByLabel('Mobile 1').fill('9555500001');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(/may be the same person/)).toBeVisible();
  await page.getByRole('checkbox', { name: 'This is a different person' }).check();
}

const SCREENS: { name: string; go: (page: Page) => Promise<void> }[] = [
  { name: 'customers list', go: async (p) => { await p.goto('/customers'); await expect(p.locator(`[data-row-id="${MATRIX_CID}"]`)).toBeVisible(); } },
  { name: 'customers panel', go: async (p) => { await p.goto(`/customers?open=${MATRIX_CID}`); await expect(p.getByRole('dialog', { name: MATRIX_NAME })).toBeVisible(); } },
  { name: 'customers panel (not found)', go: async (p) => { await p.goto('/customers?open=CID0000999'); await expect(p.getByRole('dialog', { name: 'Customer not found' })).toBeVisible(); } },
  { name: 'registration step 1', go: async (p) => { await p.goto('/customers/new'); await expect(p.getByRole('heading', { name: 'Step 1 of 5: Aadhaar' })).toBeVisible(); } },
  { name: 'registration step 1 (manual)', go: async (p) => { await p.goto('/customers/new'); await p.getByRole('button', { name: 'Enter details manually' }).click(); await expect(p.getByLabel('Aadhaar number')).toBeVisible(); } },
  { name: 'registration step 2 with errors', go: async (p) => { await toDetails(p); await p.getByRole('button', { name: 'Continue' }).click(); await expect(p.getByText('Enter the full name.')).toBeVisible(); } },
  {
    name: 'registration step 3', go: async (p) => {
      await toDetails(p);
      await p.getByLabel('Full name').fill('Step Three');
      await p.getByLabel('Address').fill('3 Test Street');
      await p.getByLabel('Mobile 1').fill('9555500002');
      await p.getByRole('button', { name: 'Continue' }).click();
      await p.getByLabel('Name on PAN').fill('Step 3');
      await expect(p.getByText(/Name match \d+%/)).toBeVisible();
    },
  },
  { name: 'registration step 4 (possible duplicate)', go: async (p) => { await toDuplicates(p); await expect(p.getByLabel('Why is this a different person?')).toBeVisible(); } },
  {
    name: 'registration step 5', go: async (p) => {
      await toDuplicates(p);
      await p.getByLabel('Why is this a different person?').fill('Different person, test only');
      await p.getByRole('button', { name: 'Continue' }).click();
      await expect(p.getByRole('button', { name: 'Save customer' })).toBeVisible();
    },
  },
];

for (const theme of ['light', 'dark'] as const) {
  test.describe(`T2 ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    for (const s of SCREENS) {
      test(`accessibility: ${s.name}`, async ({ page }) => {
        await s.go(page);
        await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
        expect(await seriousViolations(page)).toEqual([]);
        if (theme === 'light') await noSidewaysScroll(page);
      });
    }
  });
}

test('customers list: table on wide screens, cards on phones; tap targets 44px on phones', async ({ page, viewport }) => {
  await page.goto('/customers');
  await expect(page.locator(`[data-row-id="${MATRIX_CID}"]`)).toBeVisible();
  const header = page.locator('thead').first();
  if (viewport!.width < 640) await expect(header).toBeHidden();
  else await expect(header).toBeVisible();
  if (viewport!.width >= 640) return;
  for (const name of ['Register a customer', 'Search']) {
    const box = await page.getByRole(name === 'Search' ? 'button' : 'link', { name, exact: true }).boundingBox();
    expect(box!.height, name).toBeGreaterThanOrEqual(44);
  }
  await toDetails(page);
  for (const name of ['Continue', 'Back', 'Add another number']) {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox();
    expect(box!.height, name).toBeGreaterThanOrEqual(44);
  }
});

test('customers panel is full-screen on phones and a side panel from 640 px', async ({ page, viewport }) => {
  await page.goto(`/customers?open=${MATRIX_CID}`);
  const panel = page.getByRole('dialog', { name: MATRIX_NAME });
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  if (viewport!.width < 640) expect(box!.width).toBeGreaterThanOrEqual(viewport!.width - 1);
  else expect(box!.width).toBeLessThan(viewport!.width);
});
