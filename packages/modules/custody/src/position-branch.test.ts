// Final review I1: a branch's gold position is the gold in its premises (its counters and lockers, whichever branch
// booked the lot) plus its own gold not at a counter or locker (on the road, at an institution). A lot booked at B1 and
// carried to the B2 locker is counted under that locker in B2's view, not in B1's — and no row is ever labelled with a
// raw key. The branch totals add up to the all-branch total.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { approveRate, bookLot, moveTo, setupDWorld, type BookedLot, type DWorld } from './test-support/d-world';
import { goldPosition, positionLots } from './position';

let t: TestDb;
let w: DWorld;
let moved: BookedLot;
let atHome: BookedLot;
let onRoad: BookedLot;
const DAY = '2026-11-28';

beforeAll(async () => {
  t = await createTestDb();
  w = await setupDWorld(t.db);
  await approveRate(t.db, w, DAY, 916, 600_000n);
  moved = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 4_000 }] });
  await moveTo(t.db, w, moved.lotId, { locker: w.locker2 }); // B1's lot, now in B2's locker
  atHome = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 1_000 }] });
  onRoad = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 2_000 }] });
  await moveTo(t.db, w, onRoad.lotId, 'RUNNER'); // B1's lot on the road
}, 120_000);
afterAll(async () => { await t.drop(); });

describe('I1: the branch position follows where the gold is', () => {
  it('a B1 lot in the B2 locker counts under that locker for B2, not for B1; no raw labels; branch totals add up', async () => {
    const b2 = await goldPosition(t.db, w.banker2.actor, { asOf: DAY });
    const b1 = await goldPosition(t.db, w.banker.actor, { asOf: DAY });
    const all = await goldPosition(t.db, w.md.actor, { asOf: DAY });

    expect(b2.byLocation.find((r) => r.key === `LOCATION:${w.locker2}`)).toMatchObject({ count: 1, netMg: 4_000, label: 'Locker 1 (L1)' });
    expect(b2.total).toMatchObject({ count: 1, netMg: 4_000 });
    expect(b1.total).toMatchObject({ count: 2, netMg: 3_000 });
    expect(b1.inTransit).toMatchObject({ count: 1, netMg: 2_000 }); // its own gold on the road
    for (const p of [b1, b2, all]) {
      for (const r of p.byLocation) expect(r.label, r.key).not.toMatch(/^LOCATION:/);
      expect(p.byLocation.map((r) => r.key).every((k) => k.startsWith('LOCATION:'))).toBe(true);
    }
    expect(b1.byLocation.map((r) => r.key)).not.toContain(`LOCATION:${w.locker2}`);
    expect(b1.total.netMg + b2.total.netMg).toBe(all.total.netMg);
    expect(b1.total.count + b2.total.count).toBe(all.total.count);

    const behind = await positionLots(t.db, w.banker2.actor, { asOf: DAY, place: `LOCATION:${w.locker2}` });
    expect(behind.rows.map((r) => r.lotId)).toEqual([moved.lotId]);
    expect((await positionLots(t.db, w.banker.actor, { asOf: DAY })).rows.map((r) => r.lotId).sort()).toEqual([atHome.lotId, onRoad.lotId].sort());
  });
});
