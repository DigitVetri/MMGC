import { test as setup } from '@playwright/test';
import { E2E } from './fixtures';
import { loginAs } from './helpers';

// Stage 3b contracts: the witness's session for the hand-back screens (stage3b-contracts-a11y.spec.ts). The Operations
// and Locker screens use viewOps (stage3a-auth.setup.ts) and locker1 (stage4-auth.setup.ts).
setup('sign in as the witness once for the Stage 3b accessibility matrix', async ({ page }) => {
  await loginAs(page, E2E.witness);
  await page.context().storageState({ path: 'e2e/.auth/witness.json' });
});
