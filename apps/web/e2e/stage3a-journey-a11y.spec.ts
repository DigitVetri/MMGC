// Stage 3a integration (G): the gold-loan journey at every screen size (the matrix projects run this file), with axe
// (no serious or critical violations) and no sideways scrolling on each screen along the way.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createDb } from '@mmgc/db';
import { E2E_DATABASE_URL } from './env';
import { goldLoanJourney } from './stage3a-journey-flow';
import { retireJourney, seedJourney, type JourneySeed } from './stage3a-journey-seed';

// The journey signs people in and out itself.
test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(600_000);

const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
let seed: JourneySeed;
test.beforeAll(async () => { seed = await seedJourney(); });
test.afterAll(async () => {
  await retireJourney(seed);
  await pool.end();
});

async function screenCheck(page: Page, screen: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} (${v.nodes.length})`);
  expect(serious, screen).toEqual([]);
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideways, `${screen}: no sideways scrolling`).toBeLessThanOrEqual(1);
}

test('the gold-loan journey: every screen passes axe and fits the screen', async ({ page }) => {
  await goldLoanJourney(page, db, seed, screenCheck);
});
