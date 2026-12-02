// Stage 4 track D on every screen size (viewing MD): the gold position (with its drill-down open), the insurance screen
// (policy panel, new-policy form), the home card and the settings section — h1, no serious / critical axe violation,
// no sideways scrolling, light and dark; the position's tables are cards on a phone.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { eq, insurancePolicies, staff } from '@mmgc/db';
import { E2E } from './fixtures';
import { seedPositionWorld, withE2eDb, type PositionSeed } from './position-insurance-seed';

let seed: PositionSeed;
let policyId = '';

test.beforeAll(async () => {
  seed = await seedPositionWorld();
  policyId = await withE2eDb(async (db) => {
    const [md] = await db.select().from(staff).where(eq(staff.mobile, E2E.md1.mobile));
    const [p] = await db.insert(insurancePolicies).values({
      insurer: 'New India Assurance', policyNo: `A11Y-${seed.lockerCode}`, coverPaise: 100_000n, scope: 'LOCATIONS', locationIds: [seed.locationId!],
      validFrom: '2026-01-01', validTo: '2030-12-31', createdBy: md!.id,
    }).returning();
    return p!.id;
  });
});

async function seriousViolations(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
}

const pages = () => [
  '/custody/position', `/custody/position?open=${encodeURIComponent(`loc.LOCATION:${seed.locationId}`)}`, '/custody/insurance',
  `/custody/insurance?open=${policyId}`, '/custody/insurance?open=new', '/', '/admin/settings',
];

for (const theme of ['light', 'dark'] as const) {
  test.describe(`track D screens, ${theme} mode`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await context.addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
    });
    test('accessibility and no sideways scrolling', async ({ page }) => {
      for (const path of pages()) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 }).first(), path).toBeVisible();
        await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toHaveCount(0);
        if (path.includes('open=')) await expect(page.getByRole('dialog'), path).toBeVisible();
        expect(await seriousViolations(page), path).toEqual([]);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, path).toBeLessThanOrEqual(1);
      }
    });
  });
}

test('the position’s tables are cards on a phone; the drill-down lists the lot', async ({ page, viewport }) => {
  await page.goto(`/custody/position?open=${encodeURIComponent(`loc.LOCATION:${seed.locationId}`)}`);
  const header = page.getByRole('table', { name: 'Gold held by location' }).locator('thead');
  if (viewport!.width < 640) await expect(header).toBeHidden();
  else await expect(header).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('link', { name: seed.lotNo })).toBeVisible();
});
