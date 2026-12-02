// Track C: what the runner's phone shows (pure): queued steps reflected before they reach the server, the live weight
// difference, IST times, and every message key the screens use exists.
import { describe, expect, it } from 'vitest';
import field from '../../../../../messages/en/field.json';
import transit from '../../../../../messages/en/transit.json';
import { istTime, weighedDifference, withQueue, type FieldSnapshot } from './snapshot';

const snap: FieldSnapshot = {
  staffId: 's', takenAt: '2026-12-02T05:00:00.000Z',
  carried: [{ lotId: 'L1', lotNo: 'LOT000001', referenceGrossMg: 10_250, referenceNetMg: 10_000, frozen: false, since: '2026-12-02T04:00:00.000Z', pendingHandoverRef: null }],
  toReceive: [{
    handoverId: 'H2', ref: 'HO000002', lotId: 'L2', lotNo: 'LOT000002', fromKind: 'LOCATION', fromLocationName: 'Locker 1', fromBranchName: 'HO', fromStaffName: 'Latha',
    referenceGrossMg: 5_000, referenceNetMg: 4_900, startedAt: '2026-12-02T04:30:00.000Z',
  }],
  lockers: [], rules: { runnerLocation: null, weightToleranceMg: 0, toleranceSet: false },
};

describe('the phone\'s view with queued steps', () => {
  it('nothing queued: the server\'s lists as they are', () => {
    const v = withQueue(snap, []);
    expect(v.toReceive.map((h) => h.handoverId)).toEqual(['H2']);
    expect(v.carried).toEqual([{ ...snap.carried[0], receiptQueued: false, deliveryQueued: false }]);
  });

  it('a queued receipt moves its lot to "Gold I carry" (waiting to send); a queued delivery marks the lot', () => {
    const v = withQueue(snap, [
      { kind: 'RECEIVE_HANDOVER', payload: { handoverId: 'H2' } },
      { kind: 'START_HANDOVER', payload: { lotId: 'L1' } },
      { kind: 'CHECKPOINT', payload: { lotIds: ['L1'] } },
    ]);
    expect(v.toReceive).toEqual([]);
    expect(v.carried.map((c) => [c.lotNo, c.receiptQueued, c.deliveryQueued])).toEqual([['LOT000001', false, true], ['LOT000002', true, false]]);
  });
});

describe('the live weight readout (gross vs reference, whole mg)', () => {
  // Worked examples: reference 10.250 g = 10 250 mg.
  it.each([
    ['10.250', 0], // 10 250 − 10 250 = 0 → "Matches"
    ['10.130', -120], // 10 130 − 10 250 = −120 mg → "0.120 g lighter"
    ['10.251', 1], // 10 251 − 10 250 = +1 mg → "0.001 g heavier" (freezes at tolerance 0)
    ['10.3', 50], // 10 300 − 10 250 = +50 mg
  ])('%s g → %i mg', (typed, diff) => { expect(weighedDifference(typed, 10_250)).toBe(diff); });
  it('not a weight yet → no readout', () => {
    for (const bad of ['', '10,250', '10.2501', '-1', '0', 'abc']) expect(weighedDifference(bad, 10_250)).toBeNull();
  });
});

describe('dates and messages', () => {
  it('IST date-time in the app\'s style, never ISO', () => {
    expect(istTime('2026-12-02T09:34:00.000Z')).toBe('2 Dec 2026, 15:04');
  });

  it('every reason code the server stores has a message on the phone and on the board', () => {
    const codes = ['HANDOVER_CANCELLED', 'HANDOVER_TAKEN', 'LOT_FROZEN', 'LOT_MOVED', 'REFERENCE_CHANGED', 'LOT_HAS_OPEN_HANDOVER', 'LOT_NOT_HELD',
      'REFUSED_BY_DATABASE', 'NOT_FOR_YOU', 'UNKNOWN_HANDOVER', 'UNKNOWN_LOT', 'NOT_A_FIELD_LEG', 'NEEDS_SIGNAL', 'FORBIDDEN', 'LOCATION_REFUSED',
      'LOCATION_REASON_MISSING', 'LOCATION_NOT_TAKEN', 'PHOTOS_REFUSED'];
    for (const c of codes) {
      expect(field.reasons, c).toHaveProperty(c);
      expect(transit.conflicts.reasons, c).toHaveProperty(c);
    }
    for (const r of ['OFFLINE', 'SIGNED_OUT', 'WAITING_FOR_SETTING', 'TRY_AGAIN', 'REFUSED']) expect(field.status.stopped).toHaveProperty(r);
    for (const r of ['APPLIED', 'CONFLICT', 'REJECTED', 'NOT_SENT']) expect(field.outcomes).toHaveProperty(r);
    for (const k of ['DEPARTED', 'ARRIVED', 'PING']) expect(field.checkpoint).toHaveProperty(k);
  });
});
