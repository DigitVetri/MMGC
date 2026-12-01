// Stage 3b contracts: E2E seeds for the servicing tracks (plan §2 "Web").
// seedStage3bSettings(db, overrides): every required Stage 3b setting saved explicitly — MMGC's answer where there is
// one, else a TEST value (not an MMGC rule; STAGE3B_TEST_SETTINGS in @mmgc/platform/testing). Specs that change one
// restore it. Pass `null` for a key to leave it as it is.
import { eq, staff, type Db } from '@mmgc/db';
import { STAGE3B_TEST_SETTINGS, saveStage3bTestSettings, type Stage3bRequiredSettingKey } from '@mmgc/platform/testing';
import { E2E } from './fixtures';

export { STAGE3B_TEST_SETTINGS };

export async function seedStage3bSettings(db: Db, overrides: Partial<Record<Stage3bRequiredSettingKey, unknown | null>> = {}): Promise<void> {
  const [md] = await db.select({ id: staff.id }).from(staff).where(eq(staff.mobile, E2E.md1.mobile));
  await saveStage3bTestSettings(db, md!.id, overrides);
}
