// Track E: the scheme service saves a non-gold scheme only with its EMI settings (every EMI rule chosen; REDUCING only,
// 1.8) and reads them back; a non-gold version saved before EMI settings reads as "EMI settings needed".
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_EMI_SCHEME_CONFIG, createTestDb, insertTestEmiScheme, type TestDb } from '@mmgc/db/testing';
import { LATE_CHARGE_PERCENT_NOT_YET_MESSAGE } from '@mmgc/domain';
import { schemeVersions, schemes } from '@mmgc/db';
import { ValidationError } from '@mmgc/platform';
import { makeStaff, seedConcern } from '@mmgc/platform/testing';
import { addSchemeVersion, createScheme, emiSchemeVersion, getScheme, listSchemes } from './index';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
let concernId: string;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'], name: 'MD One' });
  concernId = (await seedConcern(t.db, 'GRC')).id;
});
afterAll(async () => { await t.drop(); });

describe('EMI schemes', () => {
  it('creates a bike scheme with EMI settings and lists them (no interest config)', async () => {
    const r = await createScheme(t.db, md.actor, { code: 'bike-18', name: 'Bike 18%', concernId, loanType: 'BIKE', config: TEST_EMI_SCHEME_CONFIG });
    const s = (await listSchemes(t.db)).find((x) => x.id === r.schemeId)!;
    expect(s).toMatchObject({ loanType: 'BIKE', config: null, configError: null, emiNeeded: false, emi: { kind: 'EMI', rateBps: 1800, method: 'REDUCING' } });
    await addSchemeVersion(t.db, md.actor, r.schemeId, { ...TEST_EMI_SCHEME_CONFIG, rateBps: 1600 }, 1);
    expect((await getScheme(t.db, r.schemeId)).versions.map((v) => v.emi?.rateBps)).toEqual([1600, 1800]);
  });

  it('refuses a non-gold scheme without EMI settings, a missing EMI rule, FLAT, and an EMI config on a gold scheme', async () => {
    await expect(createScheme(t.db, md.actor, { code: 'car-x', name: 'Car', concernId, loanType: 'CAR', config: { schemaVersion: 2, emiMethod: 'REDUCING' } }))
      .rejects.toThrow('Save this scheme with its EMI settings');
    const { lateCharge: _l, ...noLate } = TEST_EMI_SCHEME_CONFIG;
    await expect(createScheme(t.db, md.actor, { code: 'car-y', name: 'Car', concernId, loanType: 'CAR', config: noLate })).rejects.toBeInstanceOf(ValidationError);
    await expect(createScheme(t.db, md.actor, { code: 'car-z', name: 'Car', concernId, loanType: 'CAR', config: { ...TEST_EMI_SCHEME_CONFIG, method: 'FLAT' } }))
      .rejects.toBeInstanceOf(ValidationError);
    await expect(createScheme(t.db, md.actor, { code: 'gold-e', name: 'Gold', concernId, loanType: 'GOLD', config: TEST_EMI_SCHEME_CONFIG })).rejects.toBeInstanceOf(ValidationError);
  });

  it('M2 I-12: a percentage late charge is refused at save (its part-month rule is not given), with the message on the field', async () => {
    const percent = { ...TEST_EMI_SCHEME_CONFIG, lateCharge: { kind: 'PERCENT_PER_MONTH_ON_OVERDUE', bps: 200, graceDays: 3 } };
    await expect(createScheme(t.db, md.actor, { code: 'car-pct', name: 'Car', concernId, loanType: 'CAR', config: percent }))
      .rejects.toMatchObject({ fieldErrors: { lateCharge: LATE_CHARGE_PERCENT_NOT_YET_MESSAGE } });
    // A version stored with it before this fix takes no new loans (submit / payout / booking refuse it in plain words).
    const s = await insertTestEmiScheme(t.db, concernId, 'CAR', percent);
    await expect(emiSchemeVersion(t.db, s.schemeId, 1, 'CAR')).rejects.toThrow(LATE_CHARGE_PERCENT_NOT_YET_MESSAGE);
  });

  it('a non-gold version saved before EMI settings reads as needing them', async () => {
    const [s] = await t.db.insert(schemes).values({ code: 'OLD-PL', name: 'Old personal', concernId, loanType: 'UNSECURED' }).returning();
    await t.db.insert(schemeVersions).values({ schemeId: s!.id, version: 1, config: {
      interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'CALENDAR', partMonth: 'ROUND_UP', minimumDays: 15, graceDays: 7, penalRateBps: 200,
      penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: null, loanPerGramPaise: {}, emiMethod: 'REDUCING',
    } });
    expect((await listSchemes(t.db)).find((x) => x.id === s!.id)).toMatchObject({ emi: null, emiNeeded: true });
  });
});
