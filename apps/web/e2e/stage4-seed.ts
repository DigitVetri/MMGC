// Stage 4 contracts: E2E seeds for the custody tracks (plan §3.9).
// - seedStage4Settings(db, overrides): every required custody / insurance setting saved explicitly (TEST values — not
//   MMGC rules; specs that change one restore it). Pass `null` for a key to leave it unset (the "not set" paths).
// - seedBookedLotAt(db, { at, … }): a booked-looking NATIVE gold loan (USED appraisal, jewels with photos, DISBURSAL
//   event) whose lot has its INTAKE at the HO counter (held by the appraiser), then is moved by received hand-overs to
//   a locker (created when missing), or to a person. Fresh codes per call, so specs never collide.
import { randomInt, randomUUID } from 'node:crypto';
import {
  and, appraisals, branches, concerns, custodyLocations, customers, desc, eq, jewels, loanEvents, loans, settings, staff, type Db,
} from '@mmgc/db';
import { insertTestGoldLot, insertTestScheme, moveTestGoldLot } from '@mmgc/db/testing';
import { E2E } from './fixtures';

type Stage4Key =
  | 'custody.weightToleranceMg' | 'custody.handoverAlert' | 'custody.counterToLocker' | 'custody.unfreeze' | 'custody.audit' | 'custody.openingLots'
  | 'custody.transitAlert' | 'custody.runnerLocation' | 'custody.syncConflict' | 'insurance.check';

/** Test values (not MMGC rules). The tolerance is 0 mg, as decided for an unset tolerance (28 Nov), so mismatches freeze. */
export const STAGE4_TEST_SETTINGS: Record<Stage4Key, unknown> = {
  'custody.weightToleranceMg': 0,
  'custody.handoverAlert': { receiverAfterMinutes: 10, ohAfterMinutes: 30 },
  'custody.counterToLocker': { mode: 'WITHIN_MINUTES', minutes: 60 },
  'custody.unfreeze': { excludeInvolvedStaff: true, allowReferenceCorrection: true },
  'custody.audit': {
    frequency: 'WEEKLY', sample: { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 2 }, startWindow: { from: '00:00', to: '23:59' },
    completeWithinHours: 8, secondPersonRoles: ['OH', 'COMPLIANCE'],
  },
  'custody.openingLots': { sheetWeightDifference: 'FLAG_TO_OH' },
  'custody.transitAlert': { ohAfterMinutes: 60, mdAfterMinutes: 120 },
  'custody.runnerLocation': { whenUnavailable: 'ALLOW_WITH_REASON_AND_ALERT' },
  'custody.syncConflict': { freezeLot: true },
  'insurance.check': { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null },
};

const staffOf = async (db: Db, mobile: string) => (await db.select().from(staff).where(eq(staff.mobile, mobile)))[0]!;

/**
 * Saves every Stage 4 setting (a new version only when the value differs from the current one). `overrides` replaces
 * values; a `null` override leaves that key as it is when never saved (the settings table is append-only, so a saved
 * value cannot be "unset" again — specs that need "not set" use a fresh key path or the DB tests).
 */
export async function seedStage4Settings(db: Db, overrides: Partial<Record<Stage4Key, unknown | null>> = {}): Promise<void> {
  const md = await staffOf(db, E2E.md1.mobile);
  for (const [key, base] of Object.entries(STAGE4_TEST_SETTINGS) as [Stage4Key, unknown][]) {
    const value = key in overrides ? overrides[key] : base;
    if (value === null || value === undefined) continue;
    const [cur] = await db.select().from(settings).where(eq(settings.key, key)).orderBy(desc(settings.version)).limit(1);
    if (cur && JSON.stringify(cur.value) === JSON.stringify(value)) continue;
    await db.insert(settings).values({ key, version: (cur?.version ?? 0) + 1, value, createdBy: md.id });
  }
}

export type LotPlaceSeed =
  | { at: 'COUNTER' }
  | { at: 'LOCKER'; lockerCode?: string; branch?: 'HO' | 'B2'; receiverMobile?: string }
  | { at: 'STAFF'; holderMobile: string };

export interface SeededLot {
  lotId: string;
  lotNo: string;
  loanId: string;
  subHead: string;
  locationId: string | null;
  referenceGrossMg: number;
  referenceNetMg: number;
}

/** A booked-looking gold loan whose lot is at the counter, in a locker or with a person (received hand-overs). */
export async function seedBookedLotAt(db: Db, place: LotPlaceSeed = { at: 'COUNTER' }): Promise<SeededLot> {
  const run = randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  const [ho] = await db.select().from(branches).where(eq(branches.code, 'HO'));
  const [grc] = await db.select().from(concerns).where(eq(concerns.code, 'GRC'));
  const appraiser = await staffOf(db, E2E.appraiser.mobile);
  const scheme = await insertTestScheme(db, grc!.id);
  const fullName = `Custody Seed ${run}`;
  const [c] = await db.insert(customers).values({
    cid: `CID${randomInt(10_000_000, 99_999_999)}`, branchId: ho!.id, fullName, nameNormalised: fullName.toLowerCase(),
  }).returning();
  const [a] = await db.insert(appraisals).values({ customerId: c!.id, branchId: ho!.id, appraiserStaffId: appraiser.id }).returning();
  const [j] = await db.insert(jewels).values({
    appraisalId: a!.id, lineNo: 1, description: 'Rope chain', category: 'CHAIN', grossMg: 10_250, stoneMg: 250, netMg: 10_000, testedPurityPpt: 916,
    purityPpt: 916, testMethod: 'XRF', createdBy: appraiser.id, photoKeys: [`vault/appraisals/${a!.id}/jewels/j1/1.png`],
  }).returning();
  await db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: 10_000, metalValuePaise: 7_200_000n,
  }).where(eq(appraisals.id, a!.id));
  await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  const subHead = `GRC S4${run}`;
  let loanId = '';
  const lot = await insertTestGoldLot(db, {
    lotNo: `LOT${randomInt(100_000_000, 999_999_999)}`, ownerKind: 'LOAN', customerId: c!.id, branchId: ho!.id, referenceGrossMg: 10_250,
    referenceNetMg: 10_000, referencePhotoKeys: [`vault/gold-lots/e2e-${run}/reference/1.png`], createdBy: appraiser.id,
  }, {
    holderStaffId: appraiser.id,
    alsoInTx: async (tx, l) => {
      const [loan] = await tx.insert(loans).values({
        customerId: c!.id, concernId: grc!.id, type: 'GOLD', subHead, principalPaise: 5_000_000n, source: 'NATIVE', loanDate: '2026-11-28',
        ...scheme, appraisalId: a!.id, goldLotId: l.id, createdBy: appraiser.id,
      }).returning();
      loanId = loan!.id;
    },
  });
  await db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.id, j!.id));
  await db.insert(loanEvents).values({
    loanId, seq: 1, kind: 'DISBURSAL', eventDate: '2026-11-28', principalPaise: 5_000_000n, createdBy: appraiser.id,
    payload: { requestId: randomUUID(), payoutId: randomUUID(), mode: 'CASH', ledgerTransactionId: randomUUID() },
  });
  let locationId: string | null = (await db.select({ id: custodyLocations.id }).from(custodyLocations)
    .where(and(eq(custodyLocations.branchId, ho!.id), eq(custodyLocations.kind, 'COUNTER'))))[0]!.id;
  if (place.at === 'LOCKER') {
    const [b] = await db.select().from(branches).where(eq(branches.code, place.branch ?? 'HO'));
    const code = place.lockerCode ?? 'L1';
    await db.insert(custodyLocations).values({ branchId: b!.id, kind: 'LOCKER', code, name: `Locker ${code}` }).onConflictDoNothing();
    const [locker] = await db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, b!.id), eq(custodyLocations.code, code)));
    const receiver = await staffOf(db, place.receiverMobile ?? (place.branch === 'B2' ? E2E.locker2.mobile : E2E.locker1.mobile));
    await moveTestGoldLot(db, lot.id, { locationId: locker!.id, staffId: receiver.id }, { giverStaffId: appraiser.id });
    locationId = locker!.id;
  } else if (place.at === 'STAFF') {
    const holder = await staffOf(db, place.holderMobile);
    await moveTestGoldLot(db, lot.id, { staffId: holder.id }, { giverStaffId: appraiser.id });
    locationId = null;
  }
  return { lotId: lot.id, lotNo: lot.lotNo, loanId, subHead, locationId, referenceGrossMg: 10_250, referenceNetMg: 10_000 };
}
