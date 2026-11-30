import { test as setup } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

// Stage 3a: sessions for the accessibility matrix of screens the viewing MD may not open (stage3a-a11y.spec.ts).
// File name matches the setup project's /auth\.setup\.ts/ pattern, so it runs once before the viewport projects.
for (const [key, user] of [['viewOps', E2E.viewOps], ['viewAppraiser', E2E.viewAppraiser], ['viewAccounts', E2E.viewAccounts]] as const) {
  setup(`sign in as ${key} once for the Stage 3a accessibility matrix`, async ({ page }) => {
    await loginAs(page, user);
    await page.context().storageState({ path: `e2e/.auth/${key}.json` });
  });
}
