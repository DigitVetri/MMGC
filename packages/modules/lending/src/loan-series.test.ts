import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { branches, concerns, counters, customers, eq, loans, settings } from '@mmgc/db';
import { SettingUnreadableError, ValidationError, updateSetting } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { GOLD_LOT_COUNTER, LOAN_SUB_HEAD_MAX_SKIP, formatSubHead, loanSeriesCounterName, nextGoldLotNo, nextLoanSubHead } from './index';

let t: TestDb;
let md: Awaited<ReturnType<typeof makeStaff>>;
let concernId: string;
beforeAll(async () => {
  t = await createTestDb();
  md = await makeStaff(t.db, { roles: ['MD'] });
  concernId = (await t.db.insert(concerns).values({ code: 'GRC', name: 'GRC' }).returning())[0]!.id;
  await t.db.insert(concerns).values({ code: 'MAX', name: 'MAX' });
});
afterAll(async () => { await t.drop(); });

const series = (nextNumber: number, extra: object[] = []) =>
  updateSetting(t.db, md.actor, 'loan.series', [{ concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC ', nextNumber, padding: 0 }, ...extra]);

describe('loan series (D8)', () => {
  it('formats prefix + padded number', () => {
    expect(formatSubHead({ prefix: 'GRC ', padding: 0 }, 5971)).toBe('GRC 5971');
    expect(formatSubHead({ prefix: 'MAX', padding: 4 }, 7)).toBe('MAX0007');
    expect(loanSeriesCounterName('GRC', 'GOLD')).toBe('loan.series:GRC:GOLD');
  });
  it('refuses when no series is set up for the concern and loan type', async () => {
    await expect(nextLoanSubHead(t.db, 'GRC', 'GOLD')).rejects.toThrow(ValidationError);
  });
  it('starts at the setting’s next number and then counts in its own counter (never updateSetting)', async () => {
    await series(5970);
    expect(await nextLoanSubHead(t.db, 'GRC', 'GOLD')).toBe('GRC 5970');
    expect(await nextLoanSubHead(t.db, 'GRC', 'GOLD')).toBe('GRC 5971');
    const [c] = await t.db.select().from(counters).where(eq(counters.name, 'loan.series:GRC:GOLD'));
    expect(c!.nextValue).toBe(5972);
  });
  it('an MD can move the series forward in the setting, never backwards', async () => {
    await series(6000, [{ concernCode: 'MAX', loanType: 'GOLD', prefix: 'MAX', nextNumber: 1, padding: 3 }]);
    expect(await nextLoanSubHead(t.db, 'GRC', 'GOLD')).toBe('GRC 6000');
    await series(10);
    expect(await nextLoanSubHead(t.db, 'GRC', 'GOLD')).toBe('GRC 6001');
  });
  it('skips forward past numbers already taken by imported loans (bounded), instead of failing every booking', async () => {
    await series(7000);
    const [b] = await t.db.select().from(branches).limit(1);
    const [c] = await t.db.insert(customers).values({ cid: 'CID0900', branchId: b!.id, fullName: 'Kumar', nameNormalised: 'kumar' }).returning();
    const scheme = await insertTestScheme(t.db, concernId);
    for (const n of [7000, 7001, 7003]) {
      await t.db.insert(loans).values({ customerId: c!.id, concernId, type: 'GOLD', subHead: `GRC ${n}`, principalPaise: 100n, source: 'NATIVE', ...scheme });
    }
    expect(await nextLoanSubHead(t.db, 'GRC', 'GOLD')).toBe('GRC 7002');
    expect(await nextLoanSubHead(t.db, 'GRC', 'GOLD')).toBe('GRC 7004');
    // A thousand taken numbers in a row: refuse with what to do (raise the next number in Settings).
    await series(20_000);
    await t.db.insert(loans).values(Array.from({ length: LOAN_SUB_HEAD_MAX_SKIP }, (_, i) => ({
      customerId: c!.id, concernId, type: 'GOLD' as const, subHead: `GRC ${20_000 + i}`, principalPaise: 100n, source: 'NATIVE' as const, ...scheme,
    })));
    await expect(nextLoanSubHead(t.db, 'GRC', 'GOLD')).rejects.toThrow(/next number/);
  });
  it('reads loan.series fail-closed (an unreadable stored value is refused, not replaced by the default)', async () => {
    await t.db.insert(settings).values({ key: 'loan.series', version: 99, value: [{ concernCode: 'grc' }] });
    await expect(nextLoanSubHead(t.db, 'GRC', 'GOLD')).rejects.toThrow(SettingUnreadableError);
    await t.db.insert(settings).values({ key: 'loan.series', version: 100, value: [{ concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC ', nextNumber: 30_000, padding: 0 }] });
  });
  it('concurrent bookings never get the same number', async () => {
    const got = await Promise.all(Array.from({ length: 8 }, () => t.db.transaction((tx) => nextLoanSubHead(tx, 'GRC', 'GOLD'))));
    expect(new Set(got).size).toBe(8);
  });
});

describe('gold lot numbers', () => {
  it('come from the seeded gold.lot counter', async () => {
    expect(GOLD_LOT_COUNTER).toBe('gold.lot');
    expect(await nextGoldLotNo(t.db)).toBe('LOT000001');
    expect(await nextGoldLotNo(t.db)).toBe('LOT000002');
  });
});
