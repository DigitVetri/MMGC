// Track D: the position export — the workbook carries the same numbers as the screen (every line and every lot), only
// the caller's words, no customer data; branch-scoped; audited with counts only.
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, auditLog, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ForbiddenError, ValidationError } from '@mmgc/platform';
import { approveRate, bookLot, moveTo, setupDWorld, type BookedLot, type DWorld } from './d-test-world';
import { exportPosition, gramsCellValue, paiseCellValue, type PositionExportLabels } from './position-export';

let t: TestDb;
let w: DWorld;
let A: BookedLot;
let B: BookedLot;
const DAY = '2026-11-28';

const TEST_LABELS: PositionExportLabels = {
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

const sheetText = (bytes: Uint8Array) => Object.entries(unzipSync(bytes)).filter(([n]) => n.endsWith('.xml')).map(([, b]) => strFromU8(b)).join('\n');

beforeAll(async () => {
  t = await createTestDb();
  w = await setupDWorld(t.db);
  await approveRate(t.db, w, DAY, 916, 600_000n);
  A = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 10_000 }] });
  await moveTo(t.db, w, A.lotId, { locker: w.locker1 });
  B = await bookLot(t.db, w, { branch: 'b2', owner: 'STOCK', jewels: [{ purity: 916, net: 1_234 }] });
}, 120_000);
afterAll(async () => { await t.drop(); });

describe('cell values (exact decimal text, never float arithmetic on paise or mg)', () => {
  it('paise and mg', () => {
    expect(paiseCellValue(8_000_050n)).toBe(80000.5);
    expect(paiseCellValue(1n)).toBe(0.01);
    expect(paiseCellValue(10n ** 17n)).toBe('1000000000000000.00'); // beyond a double's exact range: text
    expect(gramsCellValue(10_001)).toBe(10.001);
    expect(gramsCellValue(-100)).toBe(-0.1);
  });
});

describe('exportPosition', () => {
  it('the summary and every lot, with the caller’s words; audited with counts only', async () => {
    const r = await exportPosition(t.db, w.md.actor, { asOf: DAY, labels: TEST_LABELS });
    expect(r.fileName).toBe(`gold-position-${DAY}.xlsx`);
    const xml = sheetText(r.bytes);
    for (const s of ['Gold position on 28 Nov 2026', 'Valued at the approved gold rate of 28 Nov 2026.', 'All gold held', 'By location', 'By purity',
      'Locker 1 (L1)', 'MMGC stock', A.lotNo, B.lotNo, '916 · 22K: 10.000 g', '916 · 22K: 1.234 g']) {
      expect(xml).toContain(s.replace('&', '&amp;'));
    }
    // 11.234 g in all; 11_234 × 600_000 ÷ 1000 = 6_740_400 paise = 67404 rupees.
    expect(xml).toMatch(/<v>11\.234<\/v>/);
    expect(xml).toMatch(/<v>67404<\/v>/);
    expect(xml).not.toContain('Kumar'); // no customer names
    const [a] = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'custody.position_exported'), eq(auditLog.actorStaffId, w.md.id)));
    expect(a!.after).toEqual({ asOf: DAY, branchId: null, lots: 2, netMg: 11_234 });
  });
  it('branch-scoped: a Banker gets only their branch and cannot ask for another; words are required; no future day', async () => {
    const r = await exportPosition(t.db, w.banker.actor, { asOf: DAY, labels: TEST_LABELS });
    const xml = sheetText(r.bytes);
    expect(xml).toContain(A.lotNo);
    expect(xml).not.toContain(B.lotNo);
    expect(r.fileName).toBe(`gold-position-${DAY}-branch.xlsx`);
    await expect(exportPosition(t.db, w.banker.actor, { asOf: DAY, branchId: w.b2, labels: TEST_LABELS })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(exportPosition(t.db, w.locker.actor, { asOf: DAY, labels: TEST_LABELS })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(exportPosition(t.db, w.md.actor, { asOf: DAY })).rejects.toBeInstanceOf(ValidationError);
    await expect(exportPosition(t.db, w.md.actor, { asOf: '2999-01-01', labels: TEST_LABELS })).rejects.toBeInstanceOf(ValidationError);
  });
});
