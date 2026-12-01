import { test as setup } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

// Stage 4 contracts: sessions for the accessibility matrix of the custody screens the viewing MD may not open
// (stage4-contracts-a11y.spec.ts). Matches the setup project's /auth\.setup\.ts/ pattern.
for (const [key, user] of [['locker1', E2E.locker1], ['runner', E2E.runner]] as const) {
  setup(`sign in as ${key} once for the Stage 4 accessibility matrix`, async ({ page }) => {
    await loginAs(page, user);
    await page.context().storageState({ path: `e2e/.auth/${key}.json` });
  });
}
