import { test as setup } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

// A dedicated MD that no functional spec touches, so the saved session is never revoked or changed.
setup('sign in as the viewing MD once for the viewport matrix', async ({ page }) => {
  await loginAs(page, E2E.viewMd);
  await page.context().storageState({ path: 'e2e/.auth/viewMd.json' });
});
