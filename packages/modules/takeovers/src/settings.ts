// Stage 5 contracts (implemented; shared): the one way a takeover service reads a REQUIRED setting, and the snapshot copied
// at submit. While a key is unset the service refuses with that setting's own message (SettingNotSetError) and every MD
// gets takeover.settingsMissing (one per key, deduped; closed when the setting is saved — the settings screen's job).
import type { DbOrTx } from '@mmgc/db';
import { takeoverSettingsSnapshotSchema, type TakeoverSettingsSnapshot } from '@mmgc/domain';
import { SETTINGS, SettingNotSetError, ValidationError, createActionItem, getRequiredSetting, type RequiredSettingKey, type SettingValue } from '@mmgc/platform';

/** Reads a required takeover setting; unset → takeover.settingsMissing for MDs, then SettingNotSetError (plain message). */
export async function requireTakeoverSetting<K extends RequiredSettingKey>(db: DbOrTx, key: K): Promise<NonNullable<SettingValue<K>>> {
  try {
    return (await getRequiredSetting(db, key)) as NonNullable<SettingValue<K>>;
  } catch (e) {
    if (e instanceof SettingNotSetError) {
      await createActionItem(db, {
        kind: 'takeover.settingsMissing', assigneeRole: 'MD', href: '/admin/settings#takeovers', params: { setting: key },
        dedupeKey: `takeover.settingsMissing:${key}`,
      });
    }
    throw e;
  }
}

/** The plain message of a required setting while unset (for read screens that show it instead of refusing). */
export const settingMissingMessage = (key: RequiredSettingKey): string => SETTINGS[key].notSetMessage ?? 'An MD must set this in Settings.';

/** takeoverFunding.enabled is saved as off (S5-Q3: until the lawyer confirms). */
export const TAKEOVER_FUNDING_OFF_MESSAGE = 'Takeover funding is switched off in Settings. An MD switches it on once the lawyer confirms it is allowed.';

/**
 * The money settings a submitted case is held to (plan §0), copied at submit; services read the case's snapshot, never
 * live settings. Funded takeovers copy the takeoverFunding.* rules too (refused while takeoverFunding.enabled is off).
 * Read one after another (one pg client inside a transaction).
 */
export async function buildSettingsSnapshot(db: DbOrTx, opts: { funded: boolean; now?: Date }): Promise<TakeoverSettingsSnapshot> {
  const estimate = await requireTakeoverSetting(db, 'takeover.estimate');
  const fee = await requireTakeoverSetting(db, 'takeover.fee');
  const gapDaysInterest = await requireTakeoverSetting(db, 'takeover.gapDaysInterest');
  const lenderCharges = await requireTakeoverSetting(db, 'takeover.lenderCharges');
  const overpayTolerance = await requireTakeoverSetting(db, 'takeover.overpayTolerance');
  const backOut = await requireTakeoverSetting(db, 'takeover.backOut');
  const shortfall = await requireTakeoverSetting(db, 'takeover.shortfall');
  const loanTerms = await requireTakeoverSetting(db, 'takeover.loanTerms');
  let funding: TakeoverSettingsSnapshot['funding'] = null;
  if (opts.funded) {
    const enabled = await requireTakeoverSetting(db, 'takeoverFunding.enabled');
    if (!enabled) throw new ValidationError(TAKEOVER_FUNDING_OFF_MESSAGE);
    funding = {
      charge: await requireTakeoverSetting(db, 'takeoverFunding.charge'),
      chargePayer: await requireTakeoverSetting(db, 'takeoverFunding.chargePayer'),
      commitment: await requireTakeoverSetting(db, 'takeoverFunding.commitment'),
      lateHandling: await requireTakeoverSetting(db, 'takeoverFunding.lateHandling'),
    };
  }
  return takeoverSettingsSnapshotSchema.parse({
    estimate, fee, gapDaysInterest, lenderCharges, overpayTolerance, backOut, shortfall, loanTerms, funding, copiedAt: (opts.now ?? new Date()).toISOString(),
  });
}
