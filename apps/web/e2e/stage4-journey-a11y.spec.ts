// Stage 4 integration (E): the gold-custody journey at every screen size (the matrix projects run this file): axe (no
// serious or critical violations) and no sideways scrolling on each screen along the way. Every person uses the
// project's screen size. The lot is a booked-looking seed at the HO counter (the 3a booking screens are checked by
// stage3a-journey-a11y.spec.ts).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createDb } from '@mmgc/db';
import { E2E_DATABASE_URL } from './env';
import { custodyJourney } from './stage4-journey-flow';
import { seedBookedLotAt } from './stage4-seed';

// The journey signs people in itself, each on their own context.
test.use({ storageState: { cookies: [], origins: [] } });

const { db, pool } = createDb(E2E_DATABASE_URL, { max: 2 });
test.afterAll(async () => { await pool.end(); });

async function screenCheck(page: Page, screen: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} (${v.nodes.length})`);
  expect(serious, screen).toEqual([]);
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(sideways, `${screen}: no sideways scrolling`).toBeLessThanOrEqual(1);
}

test('the gold-custody journey: every screen passes axe and fits the screen', async ({ browser, baseURL }, info) => {
  test.setTimeout(900_000);
  const viewport = info.project.use.viewport ?? { width: 1440, height: 900 };
  const lot = await seedBookedLotAt(db, { at: 'COUNTER' });
  await custodyJourney(browser, baseURL!, db, { lotId: lot.lotId, lotNo: lot.lotNo }, { phone: viewport, desk: viewport, booked: false }, screenCheck);
});
