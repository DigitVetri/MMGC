// Track D (review m4): the daily check and the pickup check close insurance items in one fixed order — by dedupe key — so
// a daily close and a pickup check at the same moment never take the same item rows in opposite orders (a deadlock that
// would hold C's custody locks until deadlock_timeout). Real DB; the closing UPDATEs are read off the pg client.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, custodyHandovers, eq } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { createActionItem } from '@mmgc/platform';
import { approveRate, bookLot, moveTo, saveSetting, setupDWorld, type BookedLot, type DWorld } from './test-support/d-world';
import { checkTransitCover, runInsuranceCheck } from './insurance-check';

let t: TestDb;
let w: DWorld;
let C: BookedLot;
const at = (day: string) => new Date(`${day}T06:00:00+05:30`);

beforeAll(async () => {
  t = await createTestDb();
  w = await setupDWorld(t.db);
  const r = await approveRate(t.db, w, '2026-11-28', 916, 600_000n);
  C = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 1_000 }], bookingRates: { 916: r } });
  await moveTo(t.db, w, C.lotId, 'RUNNER');
  await saveSetting(t.db, 'insurance.check', { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null });
}, 120_000);
afterAll(async () => { await t.drop(); });

/** The dedupe keys of the action items closed (UPDATE … SET done_at) while `fn` runs, in the order they were sent. */
async function closedInOrder(fn: () => Promise<unknown>): Promise<string[]> {
  const original = pg.Client.prototype.query;
  const keys: string[] = [];
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    // node-postgres: query(text, values) or query({ text, values? }, values).
    const q = (typeof args[0] === 'string' ? { text: args[0] } : args[0]) as { text?: string; values?: unknown[] };
    const values = (q?.values ?? args[1] ?? []) as unknown[];
    if (q?.text && /^update "action_items" set "done_at"/i.test(q.text)) {
      const k = values.find((v): v is string => typeof v === 'string' && v.startsWith('insurance.'));
      if (k) keys.push(k);
    }
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
  try { await fn(); } finally { spy.mockRestore(); }
  return keys;
}

const stale = (kind: string, key: string) =>
  createActionItem(t.db, { kind, assigneeRole: 'MD', href: '/custody/insurance', params: { coverage: 'x' }, dedupeKey: `${kind}:${key}` });

describe('insurance items close in dedupe-key order (m4)', () => {
  it('the daily check: stale items made in another order close sorted', async () => {
    // Made in the order z, a, m — none of these coverages exists any more, so all three close.
    await stale('insurance.noPolicy', 'LOCATION:zzzz');
    await stale('insurance.exceedsCover', 'LOCATION:aaaa');
    await stale('insurance.checkBlocked', 'LOCATION:mmmm');
    // The setting's own items close first, on their own (the pickup check never closes them).
    const keys = (await closedInOrder(() => runInsuranceCheck(t.db, at('2026-12-01')))).filter((k) => k !== 'insurance.checkBlocked:SETTING');
    expect(keys).toEqual(expect.arrayContaining(['insurance.noPolicy:LOCATION:zzzz', 'insurance.exceedsCover:LOCATION:aaaa', 'insurance.checkBlocked:LOCATION:mmmm']));
    expect(keys).toEqual([...keys].sort());
  });
  it('the pickup check closes its coverage’s items in the same order', async () => {
    const [h] = await t.db.select({ id: custodyHandovers.id }).from(custodyHandovers)
      .where(and(eq(custodyHandovers.lotId, C.lotId), eq(custodyHandovers.toKind, 'STAFF')));
    const keys = await closedInOrder(() => t.db.transaction((tx) => checkTransitCover(tx, { handoverId: h!.id, now: at('2026-12-02') })));
    expect(keys.length).toBeGreaterThan(1);
    expect(keys).toEqual([...keys].sort());
  });
});
