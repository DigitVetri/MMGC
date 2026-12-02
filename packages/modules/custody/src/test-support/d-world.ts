// Track D test-only world (not exported from the package): two branches with their counters and a locker each, two
// concerns, the cast, approved gold rates, and booked lots built the way booking makes them — an appraisal with its
// jewels (and appraisal_gold_rates), the lot with its INTAKE and its open loan in one transaction — then moved with the
// test-only mover. Freezes are a staff flag (the kernel's STAFF_FLAG cause) written raw, like the DB tests do.
import { randomInt } from 'node:crypto';
import {
  and, appraisalGoldRates, appraisals, custodyLocations, customers, eq, goldLotFreezes, goldLots, goldRates, importBatches, jewels, loans,
  settings, staff, type Db,
} from '@mmgc/db';
import { insertTestGoldLot, insertTestScheme, moveTestGoldLot } from '@mmgc/db/testing';
import { makeStaff, seedBranch, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import type { PositionExportLabels } from '../position-export';

export interface DWorld {
  b1: string;
  b2: string;
  counter1: string;
  counter2: string;
  locker1: string;
  locker2: string;
  concernA: { id: string; code: string; name: string };
  concernB: { id: string; code: string; name: string };
  customer1: string;
  customer2: string;
  md: TestStaff;
  md2: TestStaff;
  oh: TestStaff;
  accounts: TestStaff;
  banker: TestStaff;
  banker2: TestStaff;
  appraiser: TestStaff;
  runner: TestStaff;
  locker: TestStaff;
  compliance: TestStaff;
}

const counterOf = async (db: Db, branchId: string) =>
  (await db.select().from(custodyLocations).where(and(eq(custodyLocations.branchId, branchId), eq(custodyLocations.kind, 'COUNTER'))))[0]!.id;

export async function setupDWorld(db: Db): Promise<DWorld> {
  const b1 = (await seedBranch(db)).id;
  const b2 = (await seedBranch(db, 'B2')).id;
  const md = await makeStaff(db, { roles: ['MD'] });
  const banker2 = await makeStaff(db, { roles: ['BANKER'] });
  await db.update(staff).set({ branchId: b2 }).where(eq(staff.id, banker2.id));
  banker2.actor = { ...banker2.actor, branchId: b2 };
  const concernA = await seedConcern(db, 'GRC');
  const concernB = await seedConcern(db, 'MAX');
  const [c1] = await db.insert(customers).values({ cid: 'CID0001', branchId: b1, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
  const [c2] = await db.insert(customers).values({ cid: 'CID0002', branchId: b2, fullName: 'Lakshmi', nameNormalised: 'lakshmi' }).returning();
  const [l1] = await db.insert(custodyLocations).values({ branchId: b1, kind: 'LOCKER', code: 'L1', name: 'Locker 1', createdBy: md.id }).returning();
  const [l2] = await db.insert(custodyLocations).values({ branchId: b2, kind: 'LOCKER', code: 'L1', name: 'Locker 1', createdBy: md.id }).returning();
  return {
    b1, b2, counter1: await counterOf(db, b1), counter2: await counterOf(db, b2), locker1: l1!.id, locker2: l2!.id,
    concernA: { id: concernA.id, code: concernA.code, name: concernA.name }, concernB: { id: concernB.id, code: concernB.code, name: concernB.name },
    customer1: c1!.id, customer2: c2!.id, md, md2: await makeStaff(db, { roles: ['MD'] }), oh: await makeStaff(db, { roles: ['OH'] }),
    accounts: await makeStaff(db, { roles: ['ACCOUNTS'] }), banker: await makeStaff(db, { roles: ['BANKER'] }), banker2,
    appraiser: await makeStaff(db, { roles: ['APPRAISER'] }), runner: await makeStaff(db, { roles: ['FIELD_RUNNER'] }),
    locker: await makeStaff(db, { roles: ['LOCKER'] }), compliance: await makeStaff(db, { roles: ['COMPLIANCE'] }),
  };
}

/** An approved gold rate (proposed by one MD, approved by another). */
export async function approveRate(db: Db, w: DWorld, rateDate: string, purity: number, paisePerGram: bigint): Promise<string> {
  const [r] = await db.insert(goldRates).values({
    rateDate, purity, ratePaisePerGram: paisePerGram, status: 'APPROVED', proposedBy: w.md.id, decidedBy: w.md2.id, decidedAt: new Date(),
  }).returning();
  return r!.id;
}

export interface JewelSpec { purity: number; net: number; stone?: number }
export interface BookedLot { lotId: string; lotNo: string; loanId: string | null; appraisalId: string; jewelIds: string[] }

let lotN = 0;
/**
 * A booked lot (at its branch counter, held by the appraiser) with its jewels, its open loan (unless `noLoan` / a
 * STOCK lot) and the appraisal's rates (`bookingRates`: purity → gold rate id).
 */
export async function bookLot(db: Db, w: DWorld, o: {
  branch?: 'b1' | 'b2'; jewels: JewelSpec[]; concern?: 'A' | 'B'; owner?: 'LOAN' | 'STOCK'; status?: 'UNDER_LOAN' | 'FOR_SALE';
  bookingRates?: Record<number, string>; rateDate?: string; referenceNetMg?: number; principalPaise?: bigint;
}): Promise<BookedLot> {
  const branchId = o.branch === 'b2' ? w.b2 : w.b1;
  const customerId = o.branch === 'b2' ? w.customer2 : w.customer1;
  const owner = o.owner ?? 'LOAN';
  const [a] = await db.insert(appraisals).values({ customerId, branchId, appraiserStaffId: w.appraiser.id }).returning();
  const jewelIds: string[] = [];
  let n = 0;
  for (const j of o.jewels) {
    const stone = j.stone ?? 0;
    const [row] = await db.insert(jewels).values({
      appraisalId: a!.id, lineNo: ++n, description: 'Chain', category: 'CHAIN', grossMg: j.net + stone, stoneMg: stone, netMg: j.net,
      testedPurityPpt: j.purity, purityPpt: j.purity, testMethod: 'XRF', createdBy: w.appraiser.id,
    }).returning();
    jewelIds.push(row!.id);
  }
  for (const [purity, goldRateId] of Object.entries(o.bookingRates ?? {})) {
    await db.insert(appraisalGoldRates).values({ appraisalId: a!.id, purity: Number(purity), goldRateId });
  }
  const net = o.jewels.reduce((s, j) => s + j.net, 0);
  const gross = o.jewels.reduce((s, j) => s + j.net + (j.stone ?? 0), 0);
  await db.update(appraisals).set({
    status: 'COMPLETED', completedAt: new Date(), rateDate: o.rateDate ?? '2026-11-28', valuation: {}, eligibility: {}, totalNetMg: net, metalValuePaise: 1n,
  }).where(eq(appraisals.id, a!.id));
  await db.update(appraisals).set({ status: 'USED' }).where(eq(appraisals.id, a!.id));
  const scheme = owner === 'LOAN' ? await insertTestScheme(db, o.concern === 'B' ? w.concernB.id : w.concernA.id) : null;
  let loanId: string | null = null;
  const lotNo = `LOT${String(700_000 + ++lotN)}`;
  const refNet = o.referenceNetMg ?? net;
  const lot = await insertTestGoldLot(db, {
    lotNo, ownerKind: owner, customerId: owner === 'LOAN' ? customerId : null, branchId, status: o.status ?? (owner === 'STOCK' ? 'FOR_SALE' : 'UNDER_LOAN'),
    referenceGrossMg: Math.max(gross, refNet), referenceNetMg: refNet,
  }, {
    holderStaffId: w.appraiser.id,
    alsoInTx: async (tx, l) => {
      if (owner !== 'LOAN') return;
      const [loan] = await tx.insert(loans).values({
        customerId, concernId: o.concern === 'B' ? w.concernB.id : w.concernA.id, type: 'GOLD', subHead: `G ${randomInt(1, 9_999_999)}`,
        principalPaise: o.principalPaise ?? 1_000_000n, source: 'NATIVE', goldLotId: l.id, appraisalId: a!.id, ...scheme!, loanDate: '2026-11-28',
      }).returning();
      loanId = loan!.id;
    },
  });
  for (const id of jewelIds) await db.update(jewels).set({ goldLotId: lot.id }).where(eq(jewels.id, id));
  return { lotId: lot.id, lotNo, loanId, appraisalId: a!.id, jewelIds };
}

/** Moves a lot to a locker (held by the Locker person) or to a person on the move. */
export async function moveTo(db: Db, w: DWorld, lotId: string, to: { locker: string } | 'RUNNER') {
  await moveTestGoldLot(db, lotId, to === 'RUNNER' ? { staffId: w.runner.id } : { locationId: to.locker, staffId: w.locker.id }, { giverStaffId: w.appraiser.id });
}

/** A staff flag freeze (cause STAFF_FLAG: raised by a person with a note), with the lot's flag, in one transaction. */
export async function flagFrozen(db: Db, w: DWorld, lotId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(goldLotFreezes).values({ lotId, cause: 'STAFF_FLAG', raisedBy: w.oh.id, note: 'Seal looks different' });
    await tx.update(goldLots).set({ frozen: true, frozenReason: 'STAFF_FLAG', frozenAt: new Date(), frozenBy: w.oh.id }).where(eq(goldLots.id, lotId));
  });
}

/** An imported open gold loan with no lot yet (Q14). */
export async function importedLoanWithoutLot(db: Db, w: DWorld, branch: 'b1' | 'b2' = 'b1'): Promise<string> {
  const [batch] = await db.insert(importBatches).values({
    fileName: 'x.xlsx', fileSha256: randomInt(1, 1e9).toString(16).padStart(64, 'a'), s3Key: 'vault/imports/x.xlsx', mime: 'application/vnd.ms-excel', sizeBytes: 1,
    status: 'COMMITTED', uploadedBy: w.md.id, acceptedBy: w.md.id, acceptedAt: new Date(), committedBy: w.md.id, committedAt: new Date(),
  }).returning();
  const [loan] = await db.insert(loans).values({
    customerId: branch === 'b2' ? w.customer2 : w.customer1, concernId: w.concernA.id, type: 'GOLD', subHead: `IMP ${randomInt(1, 9_999_999)}`,
    principalPaise: 100n, source: 'IMPORT', importBatchId: batch!.id,
  }).returning();
  return loan!.id;
}

/** Saves (a new version of) a setting value as an MD would. */
export async function saveSetting(db: Db, key: string, value: unknown): Promise<void> {
  const rows = await db.select({ v: settings.version }).from(settings).where(eq(settings.key, key));
  await db.insert(settings).values({ key, version: Math.max(0, ...rows.map((r) => r.v)) + 1, value });
}

/** The export's words for the tests (the screen passes goldPosition.json's). */
export const TEST_LABELS: PositionExportLabels = {
  sheetSummary: 'Position', sheetLots: 'Lots', title: 'Gold position on 28 Nov 2026', rateAt: 'Valued at the approved gold rate of {date}.',
  rateOlder: 'Latest approved rate {date}.', rateNone: 'No approved rate on or before {date}.', importedLine: 'Imported loans without a lot: {count}',
  sections: { location: 'By location', concern: 'By concern', purity: 'By purity', status: 'By status', other: 'Frozen' },
  columns: {
    group: 'Line', count: 'Lots', netGrams: 'Net (g)', valueRupees: 'Value (₹)', lotNo: 'Lot', place: 'Where', concern: 'Concern', loanSubHead: 'Loan',
    status: 'Status', frozen: 'Frozen', purities: 'Purities',
  },
  fixed: { TOTAL: 'All gold held', TRANSIT: 'In transit', INSTITUTION: 'Banks and NBFCs', FROZEN: 'Frozen lots', 'STATUS:UNDER_LOAN': 'Under loan', 'STATUS:PLEDGED_OUT': 'Pledged out', 'STATUS:FOR_SALE': 'For sale', 'OWNER:STOCK': 'MMGC stock' },
  statuses: { UNDER_LOAN: 'Under loan', FOR_SALE: 'For sale' },
  yes: 'Yes', notValued: 'Not valued',
};
