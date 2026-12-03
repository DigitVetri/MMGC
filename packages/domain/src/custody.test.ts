import { createHash, randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CUSTODY_EVENT_KINDS, FIRST_EVENT_KINDS, HANDOVER_LEGS, HANDOVER_PURPOSES, PURPOSE_EVENT_KIND, PURPOSE_STAGE, STAGE4_PURPOSES,
  auditSampleSize, auditSeedHash, auditSettingSchema, compareWeight, counterToLockerSettingSchema, custodyPhotoS3Key, custodyReplay,
  decideUnfreezeInputSchema, findHandoverLeg, formatAuditRef, formatHandoverRef, geoSchema, gramsInput, handoverAlertSettingSchema,
  insuranceCheckSettingSchema, insuranceStatus, isCustodyPhotoKey, netFromGross, offlineActionSchema, placeAfter, placeKey, positionTotals,
  proposeUnfreezeInputSchema, receiveHandoverInputSchema, selectSample, startHandoverInputSchema, transitAlertSettingSchema,
  weightToleranceSettingSchema, type CustodyReplayEvent, type PositionLot,
} from './custody';
import { sha256Hex } from './sha256';

const nodeSha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('sha256 (pure, for the audit sample)', () => {
  it('matches node:crypto, including the padding boundaries and non-ASCII text', () => {
    for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(200), 'லாட் ₹ 916']) {
      expect(sha256Hex(s)).toBe(nodeSha(s));
    }
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    fc.assert(fc.property(fc.string({ maxLength: 300 }), (s) => sha256Hex(s) === nodeSha(s)));
  });
  it('auditSeedHash is the sha256 hex the DB compares at reveal', () => {
    expect(auditSeedHash('seed-0123456789abcdef')).toBe(nodeSha('seed-0123456789abcdef'));
  });
});

describe('compareWeight (the scale reads gross; a difference beyond tolerance freezes)', () => {
  it('boundaries at tolerance 0 (unset, decision 28 Nov): any difference, either sign, is beyond it', () => {
    expect(compareWeight(10_250, 10_250, 0)).toEqual({ differenceMg: 0, withinTolerance: true });
    expect(compareWeight(10_250, 10_251, 0)).toEqual({ differenceMg: 1, withinTolerance: false });
    expect(compareWeight(10_250, 10_249, 0)).toEqual({ differenceMg: -1, withinTolerance: false });
  });
  it('boundaries at a set tolerance of 10 mg: |d| = 10 is within, 11 freezes — both signs', () => {
    // 10.250 g reference; 10.260 g weighed → +10 mg (within); 10.261 g → +11 mg (freeze); 10.240 g → −10; 10.239 g → −11.
    expect(compareWeight(10_250, 10_260, 10)).toEqual({ differenceMg: 10, withinTolerance: true });
    expect(compareWeight(10_250, 10_261, 10)).toEqual({ differenceMg: 11, withinTolerance: false });
    expect(compareWeight(10_250, 10_240, 10)).toEqual({ differenceMg: -10, withinTolerance: true });
    expect(compareWeight(10_250, 10_239, 10)).toEqual({ differenceMg: -11, withinTolerance: false });
  });
  it('is exactly |weighed − reference| ≤ tolerance for any whole-mg figures', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 5_000_000 }), fc.integer({ min: 1, max: 5_000_000 }), fc.integer({ min: 0, max: 100_000 }), (r, w, tol) => {
      const c = compareWeight(r, w, tol);
      return c.differenceMg === w - r && c.withinTolerance === (Math.abs(w - r) <= tol);
    }));
  });
  it('refuses fractions, zero or negative weights', () => {
    expect(() => compareWeight(10.5, 10, 0)).toThrow(RangeError);
    expect(() => compareWeight(0, 10, 0)).toThrow(RangeError);
    expect(() => compareWeight(10, 10, -1)).toThrow(RangeError);
  });
  it('netFromGross: weighed gross − the fixed stone weight (reference gross − reference net)', () => {
    // Reference 10.250 g gross / 10.000 g net → stone 250 mg; weighed 10.130 g gross → 9.880 g net (−120 mg both ways).
    expect(netFromGross(10_130, 10_250, 10_000)).toBe(9_880);
    expect(() => netFromGross(10_000, 10_000, 10_001)).toThrow(RangeError);
  });
});

describe('hand-over legs', () => {
  it('every purpose has legs; GPS is required exactly when a side is a person (STAFF)', () => {
    for (const p of HANDOVER_PURPOSES) {
      expect(HANDOVER_LEGS[p].length).toBeGreaterThan(0);
      for (const l of HANDOVER_LEGS[p]) expect(l.gpsRequired).toBe(l.from === 'STAFF' || l.to === 'STAFF');
    }
    expect(findHandoverLeg('TRANSFER', 'LOCATION', 'LOCATION')).toEqual({ from: 'LOCATION', to: 'LOCATION', gpsRequired: false });
    expect(findHandoverLeg('TRANSFER', 'LOCATION', 'STAFF')?.gpsRequired).toBe(true);
    expect(findHandoverLeg('TRANSFER', 'LOCATION', 'CUSTOMER')).toBeNull();
    expect(findHandoverLeg('VERIFICATION', 'LOCATION', 'LOCATION')).toBeNull();
  });
  it('Stage 4 serves TRANSFER and VERIFICATION; the others wait for 3b / 5 / 7; each purpose names its event kind', () => {
    expect([...STAGE4_PURPOSES]).toEqual(HANDOVER_PURPOSES.filter((p) => PURPOSE_STAGE[p] === '4'));
    expect(PURPOSE_EVENT_KIND.VERIFICATION).toBe('VERIFICATION_WEIGH');
    for (const p of HANDOVER_PURPOSES) expect(CUSTODY_EVENT_KINDS).toContain(PURPOSE_EVENT_KIND[p]);
  });
  it('references HO000001 / AUD000001', () => {
    expect(formatHandoverRef(1)).toBe('HO000001');
    expect(formatAuditRef(1234567)).toBe('AUD1234567');
    expect(() => formatHandoverRef(0)).toThrow(RangeError);
  });
});

describe('the replay model', () => {
  const counter = randomUUID();
  const locker = randomUUID();
  const appraiser = randomUUID();
  const runner = randomUUID();
  const ev = (lotId: string, seq: number, kind: CustodyReplayEvent['kind'], to: CustodyReplayEvent['to'], toLocationKind: CustodyReplayEvent['toLocationKind'] = null): CustodyReplayEvent =>
    ({ lotId, seq, kind, to, toLocationKind });
  it('a lot is where its last event put it', () => {
    const lot = randomUUID();
    const r = custodyReplay([
      ev(lot, 2, 'HANDOVER', { kind: 'STAFF', locationId: null, staffId: runner }),
      ev(lot, 1, 'INTAKE', { kind: 'LOCATION', locationId: counter, staffId: appraiser }, 'COUNTER'),
      ev(lot, 3, 'HANDOVER', { kind: 'LOCATION', locationId: locker, staffId: null }, 'LOCKER'),
    ]);
    expect(r.get(lot)).toEqual({ lastSeq: 3, place: { location: 'LOCKER', locationId: locker, holderStaffId: null } });
  });
  it('refuses a gap, a first event of another kind, and a second first event', () => {
    const lot = randomUUID();
    const intake = ev(lot, 1, 'INTAKE', { kind: 'LOCATION', locationId: counter, staffId: appraiser }, 'COUNTER');
    expect(() => custodyReplay([intake, ev(lot, 3, 'HANDOVER', { kind: 'STAFF', locationId: null, staffId: runner })])).toThrow(/missing/);
    expect(() => custodyReplay([ev(lot, 1, 'HANDOVER', { kind: 'STAFF', locationId: null, staffId: runner })])).toThrow(/first/);
    expect(() => custodyReplay([intake, ev(lot, 2, 'OPENING', { kind: 'STAFF', locationId: null, staffId: runner })])).toThrow(/later/);
    expect(FIRST_EVENT_KINDS).toEqual(['INTAKE', 'OPENING', 'COLLECTION']);
  });
  it('placeAfter maps each to-side to the gold_lots columns', () => {
    expect(placeAfter({ kind: 'STAFF', locationId: null, staffId: runner }, null)).toEqual({ location: 'STAFF', locationId: null, holderStaffId: runner });
    expect(placeAfter({ kind: 'CUSTOMER', locationId: null, staffId: null }, null)).toEqual({ location: 'CUSTOMER', locationId: null, holderStaffId: null });
    // Stage 5: a funded takeover's RELEASE_TO_LENDER ends with the new lender (the lot is RELEASED).
    expect(placeAfter({ kind: 'EXTERNAL_LENDER', locationId: null, staffId: null }, null)).toEqual({ location: 'EXTERNAL_LENDER', locationId: null, holderStaffId: null });
    expect(() => placeAfter({ kind: 'LOCATION', locationId: counter, staffId: null }, null)).toThrow(RangeError);
  });
});

describe('positionTotals (every gram traceable)', () => {
  const arbLot = fc.record({
    lotId: fc.uuid(),
    location: fc.constantFrom('COUNTER', 'LOCKER', 'STAFF', 'CUSTOMER') as fc.Arbitrary<PositionLot['location']>,
    locationId: fc.constantFrom('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'),
    holderStaffId: fc.constantFrom('33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'),
    status: fc.constantFrom('UNDER_LOAN', 'PLEDGED_OUT', 'FOR_SALE', 'RELEASED') as fc.Arbitrary<PositionLot['status']>,
    frozen: fc.boolean(),
    referenceGrossMg: fc.integer({ min: 1, max: 1_000_000 }),
    stoneMg: fc.integer({ min: 0, max: 1000 }),
  }).map(({ stoneMg, ...l }) => ({ ...l, referenceNetMg: Math.max(1, l.referenceGrossMg - stoneMg) }));
  it('Σ by place = Σ by status = total, for any set of lots', () => {
    fc.assert(fc.property(fc.array(arbLot, { maxLength: 60 }), (lots) => {
      const r = positionTotals(lots);
      const sum = (m: Map<string, { count: number; netMg: number; grossMg: number }>) =>
        [...m.values()].reduce((a, t) => ({ count: a.count + t.count, netMg: a.netMg + t.netMg, grossMg: a.grossMg + t.grossMg }), { count: 0, netMg: 0, grossMg: 0 });
      expect(sum(r.byPlace)).toEqual(r.total);
      expect(sum(r.byStatus as Map<string, never>)).toEqual(r.total);
      expect(r.total.netMg).toBe(lots.reduce((s, l) => s + l.referenceNetMg, 0));
      expect(r.inTransit.count).toBe(lots.filter((l) => l.location === 'STAFF').length);
      expect(r.frozen.count).toBe(lots.filter((l) => l.frozen).length);
    }));
  });
  it('place keys: a counter or locker by its row, a person on the move by the person', () => {
    expect(placeKey({ location: 'LOCKER', locationId: 'L1', holderStaffId: 'S1' })).toBe('LOCATION:L1');
    expect(placeKey({ location: 'STAFF', locationId: null, holderStaffId: 'S1' })).toBe('STAFF:S1');
    expect(placeKey({ location: 'CUSTOMER', locationId: null, holderStaffId: null })).toBe('CUSTOMER');
  });
});

describe('auditSampleSize (worked examples, arithmetic in comments)', () => {
  it('PERCENT_OF_LOTS rounds up, then the minimum, never more than the locker holds', () => {
    const r = { kind: 'PERCENT_OF_LOTS' as const, value: 5, minimumLots: 5 };
    expect(auditSampleSize(r, 40)).toBe(5); // ⌈40 × 5 ÷ 100⌉ = ⌈2⌉ = 2 → at least 5 → 5
    expect(auditSampleSize(r, 250)).toBe(13); // ⌈250 × 5 ÷ 100⌉ = ⌈12.5⌉ = 13 → 13 ≥ 5 → 13
    expect(auditSampleSize(r, 3)).toBe(3); // ⌈0.15⌉ = 1 → at least 5 → only 3 lots held → 3
    expect(auditSampleSize(r, 0)).toBe(0); // an empty locker: nothing to sample
    expect(auditSampleSize({ kind: 'PERCENT_OF_LOTS', value: 100, minimumLots: 0 }, 7)).toBe(7); // ⌈7 × 100 ÷ 100⌉ = 7
    expect(auditSampleSize({ kind: 'PERCENT_OF_LOTS', value: 10, minimumLots: 0 }, 101)).toBe(11); // ⌈10.1⌉ = 11
  });
  it('LOTS_PER_LOCKER takes the number, then the minimum, never more than held', () => {
    expect(auditSampleSize({ kind: 'LOTS_PER_LOCKER', value: 10, minimumLots: 0 }, 25)).toBe(10); // 10
    expect(auditSampleSize({ kind: 'LOTS_PER_LOCKER', value: 10, minimumLots: 0 }, 4)).toBe(4); // min(4, 10) = 4
    expect(auditSampleSize({ kind: 'LOTS_PER_LOCKER', value: 3, minimumLots: 5 }, 25)).toBe(5); // max(3, 5) = 5
  });
  it('refuses fractions and percentages above 100', () => {
    expect(() => auditSampleSize({ kind: 'PERCENT_OF_LOTS', value: 101, minimumLots: 0 }, 10)).toThrow(RangeError);
    expect(() => auditSampleSize({ kind: 'LOTS_PER_LOCKER', value: 2.5, minimumLots: 0 }, 10)).toThrow(RangeError);
    expect(() => auditSampleSize({ kind: 'LOTS_PER_LOCKER', value: 2, minimumLots: 0 }, -1)).toThrow(RangeError);
  });
});

describe('selectSample (seeded, re-derivable from the revealed seed)', () => {
  const ids = Array.from({ length: 30 }, () => randomUUID());
  const seed = 'f3b1c0de9a7e44d2b6c81f0e5a2d9c47';
  it('is deterministic, ignores the input order and duplicates, and has the asked size', () => {
    const a = selectSample(ids, seed, 5);
    expect(a).toHaveLength(5);
    expect(selectSample([...ids].reverse().concat(ids.slice(0, 3)), seed, 5)).toEqual(a);
    expect(new Set(a).size).toBe(5);
    expect(selectSample(ids, seed, 100)).toHaveLength(30);
    expect(selectSample(ids, seed, 0)).toEqual([]);
  });
  it('anyone can re-derive it: rank = sha256(`seed:lotId`) ascending, first n', () => {
    const expected = [...ids].map((id) => ({ id, r: nodeSha(`${seed}:${id}`) })).sort((x, y) => x.r.localeCompare(y.r)).slice(0, 7).map((x) => x.id);
    expect(selectSample(ids, seed, 7)).toEqual(expected);
  });
  it('a different seed gives a different sample (in practice) and a short seed is refused', () => {
    expect(selectSample(ids, `${seed}x`, 10)).not.toEqual(selectSample(ids, seed, 10));
    expect(() => selectSample(ids, 'short', 1)).toThrow(RangeError);
  });
});

describe('insuranceStatus (worked examples)', () => {
  const base = { asOf: '2026-12-01', expiryWarningDays: 30, earlyWarningPercentOfCover: null };
  it('held = cover is OK; one paisa more exceeds the cover (PDF §9.4: alert when holdings exceed the cover)', () => {
    // Cover ₹10,00,000 = 100000000 paise; valid to 30 Jan 2027 = 60 days after 1 Dec 2026.
    expect(insuranceStatus({ ...base, heldPaise: 100_000_000n, coverPaise: 100_000_000n, validTo: '2027-01-30' }))
      .toEqual({ status: 'OK', exceedsCover: false, expiring: false, earlyWarning: false, daysToExpiry: 60 });
    expect(insuranceStatus({ ...base, heldPaise: 100_000_001n, coverPaise: 100_000_000n, validTo: '2027-01-30' }).status).toBe('EXCEEDS_COVER');
  });
  it('expiring when validTo − asOf ≤ warning days (31 Dec = 30 days → expiring; 1 Jan = 31 days → OK)', () => {
    expect(insuranceStatus({ ...base, heldPaise: 1n, coverPaise: 100n, validTo: '2026-12-31' })).toMatchObject({ status: 'EXPIRING', daysToExpiry: 30 });
    expect(insuranceStatus({ ...base, heldPaise: 1n, coverPaise: 100n, validTo: '2027-01-01' })).toMatchObject({ status: 'OK', daysToExpiry: 31 });
    expect(insuranceStatus({ ...base, heldPaise: 1n, coverPaise: 100n, validTo: '2026-12-01' })).toMatchObject({ status: 'EXPIRING', daysToExpiry: 0 });
  });
  it('precedence NO_POLICY > NO_RATE > EXCEEDS_COVER > EXPIRING; an expired policy is no policy', () => {
    expect(insuranceStatus({ ...base, heldPaise: 1n, coverPaise: null, validTo: null }).status).toBe('NO_POLICY');
    expect(insuranceStatus({ ...base, heldPaise: 1n, coverPaise: 100n, validTo: '2026-11-30' }).status).toBe('NO_POLICY');
    expect(insuranceStatus({ ...base, heldPaise: null, coverPaise: 100n, validTo: '2026-12-10' })).toMatchObject({ status: 'NO_RATE', expiring: true });
    expect(insuranceStatus({ ...base, heldPaise: 101n, coverPaise: 100n, validTo: '2026-12-10' })).toMatchObject({ status: 'EXCEEDS_COVER', expiring: true });
  });
  it('the optional early warning: held × 100 ≥ cover × percent', () => {
    // Cover ₹1,00,000 = 10000000 paise at 90 %: 9000000 × 100 = 900000000 ≥ 10000000 × 90 = 900000000 → warn; one paisa less → no.
    const w = { ...base, earlyWarningPercentOfCover: 90, coverPaise: 10_000_000n, validTo: '2027-06-30' };
    expect(insuranceStatus({ ...w, heldPaise: 9_000_000n })).toMatchObject({ status: 'OK', earlyWarning: true });
    expect(insuranceStatus({ ...w, heldPaise: 8_999_999n })).toMatchObject({ status: 'OK', earlyWarning: false });
  });
});

describe('settings shapes (required, no defaults)', () => {
  it('tolerance: whole mg 0–100000', () => {
    expect(weightToleranceSettingSchema.parse(0)).toBe(0);
    expect(weightToleranceSettingSchema.safeParse(-1).success).toBe(false);
    expect(weightToleranceSettingSchema.safeParse(1.5).success).toBe(false);
  });
  it('alerts escalate in order (OH after the receiver; MDs after the OH)', () => {
    expect(handoverAlertSettingSchema.safeParse({ receiverAfterMinutes: 10, ohAfterMinutes: 30 }).success).toBe(true);
    expect(handoverAlertSettingSchema.safeParse({ receiverAfterMinutes: 30, ohAfterMinutes: 10 }).success).toBe(false);
    expect(transitAlertSettingSchema.safeParse({ ohAfterMinutes: 60, mdAfterMinutes: 120 }).success).toBe(true);
    expect(transitAlertSettingSchema.safeParse({ ohAfterMinutes: 120, mdAfterMinutes: 60 }).success).toBe(false);
  });
  it('counter → locker: within minutes, or by a time of day', () => {
    expect(counterToLockerSettingSchema.safeParse({ mode: 'WITHIN_MINUTES', minutes: 60 }).success).toBe(true);
    expect(counterToLockerSettingSchema.safeParse({ mode: 'BY_TIME_OF_DAY', time: '18:30' }).success).toBe(true);
    expect(counterToLockerSettingSchema.safeParse({ mode: 'BY_TIME_OF_DAY', time: '25:00' }).success).toBe(false);
  });
  it('audit: frequency, sample, window, hours and the second person (OH / Compliance)', () => {
    const ok = { frequency: 'WEEKLY', sample: { kind: 'PERCENT_OF_LOTS', value: 5, minimumLots: 5 }, startWindow: { from: '10:00', to: '17:00' }, completeWithinHours: 8, secondPersonRoles: ['OH', 'COMPLIANCE'] };
    expect(auditSettingSchema.safeParse(ok).success).toBe(true);
    expect(auditSettingSchema.safeParse({ ...ok, sample: { kind: 'PERCENT_OF_LOTS', value: 150, minimumLots: 0 } }).success).toBe(false);
    expect(auditSettingSchema.safeParse({ ...ok, startWindow: { from: '17:00', to: '10:00' } }).success).toBe(false);
    expect(auditSettingSchema.safeParse({ ...ok, secondPersonRoles: ['LOCKER'] }).success).toBe(false);
    expect(auditSettingSchema.safeParse({ ...ok, secondPersonRoles: [] }).success).toBe(false);
  });
  it('insurance: a valuation basis, warning days and an optional early-warning percent', () => {
    expect(insuranceCheckSettingSchema.safeParse({ valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null }).success).toBe(true);
    expect(insuranceCheckSettingSchema.safeParse({ valuationBasis: 'NONE', expiryWarningDays: 30, earlyWarningPercentOfCover: null }).success).toBe(false);
  });
});

describe('input schemas', () => {
  const id = () => randomUUID();
  it('grams are typed with up to 3 decimals and become whole mg; commas and zero are refused', () => {
    expect(gramsInput.parse('10.25')).toBe(10_250);
    expect(gramsInput.safeParse('10,25').success).toBe(false);
    expect(gramsInput.safeParse('0').success).toBe(false);
    expect(gramsInput.safeParse('1.2345').success).toBe(false);
  });
  it('receive: at least one photo; a photo mismatch needs a note', () => {
    const base = { handoverId: id(), weighedGrossGrams: '10.130', photoKeys: ['vault/gold-lots/x/custody/y/z.jpg'], geo: { status: 'NOT_REQUIRED' } };
    expect(receiveHandoverInputSchema.parse(base)).toMatchObject({ weighedGrossGrams: 10_130, photoMismatch: false, clientActionId: null });
    expect(receiveHandoverInputSchema.safeParse({ ...base, photoKeys: [] }).success).toBe(false);
    expect(receiveHandoverInputSchema.safeParse({ ...base, photoMismatch: true }).success).toBe(false);
    expect(receiveHandoverInputSchema.safeParse({ ...base, photoMismatch: true, photoMismatchNote: 'Chain clasp differs' }).success).toBe(true);
  });
  it('start: a location side names its location; a person side names the person; someone receives', () => {
    const base = { lotId: id(), purpose: 'TRANSFER', geo: { status: 'NOT_REQUIRED' } };
    expect(startHandoverInputSchema.safeParse({ ...base, to: { kind: 'LOCATION', locationId: id(), role: 'LOCKER' } }).success).toBe(true);
    expect(startHandoverInputSchema.safeParse({ ...base, to: { kind: 'LOCATION', role: 'LOCKER' } }).success).toBe(false);
    expect(startHandoverInputSchema.safeParse({ ...base, to: { kind: 'STAFF' } }).success).toBe(false);
    expect(startHandoverInputSchema.safeParse({ ...base, to: { kind: 'LOCATION', locationId: id() } }).success).toBe(false);
  });
  it('geo: OK carries a position; DENIED / UNAVAILABLE may carry a reason', () => {
    expect(geoSchema.parse({ status: 'OK', lat: 11.0168, lng: 76.9558 })).toEqual({ status: 'OK', lat: 11.0168, lng: 76.9558, accuracyM: null });
    expect(geoSchema.safeParse({ status: 'OK', lat: 95, lng: 0 }).success).toBe(false);
    expect(geoSchema.parse({ status: 'UNAVAILABLE' })).toEqual({ status: 'UNAVAILABLE', reason: null });
  });
  it('unfreeze: a reference correction carries net ≤ gross, photos and a reason; a rejection needs a note', () => {
    const p = { freezeId: id(), investigationNote: 'Scale at counter 2 was off by 0.120 g', verificationEventId: id() };
    expect(proposeUnfreezeInputSchema.parse(p).referenceCorrection).toBeNull();
    expect(proposeUnfreezeInputSchema.safeParse({ ...p, referenceCorrection: { grossGrams: '10.130', netGrams: '10.200', photoKeys: ['vault/a.jpg'], reason: 'Original scale wrong' } }).success).toBe(false);
    expect(decideUnfreezeInputSchema.safeParse({ requestId: id(), decision: 'REJECT' }).success).toBe(false);
    expect(decideUnfreezeInputSchema.safeParse({ requestId: id(), decision: 'APPROVE' }).success).toBe(true);
  });
  it('an offline action carries its id, kind, device time and the online payload', () => {
    const a = offlineActionSchema.parse({
      id: id(), kind: 'CHECKPOINT', deviceRecordedAt: '2026-12-01T10:00:00+05:30', payload: { kind: 'DEPARTED', lotIds: [id()], geo: { status: 'UNAVAILABLE' } },
    });
    expect(a.kind).toBe('CHECKPOINT');
  });
});

describe('custody photo keys (exact, never a prefix)', () => {
  it('builds and recognises only this lot and scope', () => {
    const [lot, scope, photo] = [randomUUID(), randomUUID(), randomUUID()];
    const key = custodyPhotoS3Key(lot, scope, photo, 'image/jpeg');
    expect(key).toBe(`vault/gold-lots/${lot}/custody/${scope}/${photo}.jpg`);
    expect(isCustodyPhotoKey(lot, scope, key)).toBe(true);
    expect(isCustodyPhotoKey(lot, randomUUID(), key)).toBe(false);
    expect(isCustodyPhotoKey(lot, scope, `vault/gold-lots/${lot}/custody/${scope}/../../x.jpg`)).toBe(false);
    expect(() => custodyPhotoS3Key(lot, scope, photo, 'image/gif')).toThrow(RangeError);
  });
});
