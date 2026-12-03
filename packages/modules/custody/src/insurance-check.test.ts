// Track D: the daily insurance check and the check at a runner pickup, on a real DB. Alerts only (PDF §9.4): rows once
// per day per coverage (append-only), MD items deduped per coverage and closed when the condition clears; the unset
// setting is recorded, never guessed; boundaries held = cover → OK, cover + 1 paisa → alert; expiry window; no rate.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, and, custodyHandovers, eq, insuranceChecks, isNull, loanEvents, settings } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ForbiddenError } from '@mmgc/platform';
import { approveRate, bookLot, moveTo, saveSetting, setupDWorld, type BookedLot, type DWorld } from './test-support/d-world';
import { savePolicy, withdrawPolicy } from './insurance';
import { checkTransitCover, insuranceComparisonNow, runInsuranceCheck } from './insurance-check';

let t: TestDb;
let w: DWorld;
let A: BookedLot;
let C: BookedLot;
let rate916: string;
const at = (day: string) => new Date(`${day}T06:00:00+05:30`);

beforeAll(async () => {
  t = await createTestDb();
  w = await setupDWorld(t.db);
  rate916 = await approveRate(t.db, w, '2026-11-28', 916, 600_000n);
  // A: 10.000 g of 916 in locker 1 → 10_000 × 600_000 ÷ 1000 = 6_000_000 paise (₹60,000.00).
  A = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 10_000 }], bookingRates: { 916: rate916 } });
  await moveTo(t.db, w, A.lotId, { locker: w.locker1 });
  // C: 1.000 g of 916 with a runner (branch 1) → 600_000 paise.
  C = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 1_000 }], bookingRates: { 916: rate916 } });
  await moveTo(t.db, w, C.lotId, 'RUNNER');
}, 120_000);
afterAll(async () => { await t.drop(); });

const open = async (dedupeKey: string) =>
  (await t.db.select().from(actionItems).where(and(eq(actionItems.dedupeKey, dedupeKey), isNull(actionItems.doneAt))));
const rowsOn = (day: string) => t.db.select().from(insuranceChecks).where(eq(insuranceChecks.checkDate, day));
const LOCKER = () => `LOCATION:${w.locker1}`;
const BRANCH_TRANSIT = () => `TRANSIT:BRANCH:${w.b1}`;
const COUNTER = () => `LOCATION:${w.counter1}`;
const policy = (o: Record<string, unknown>) => savePolicy(t.db, w.md.actor, {
  insurer: 'New India', policyNo: `P-${Math.random().toString(36).slice(2, 8)}`, coverPaise: '6000000', scope: 'LOCATIONS', locationIds: [w.locker1],
  validFrom: '2026-04-01', validTo: '2027-03-31', ...o,
});

describe('runInsuranceCheck', () => {
  it('setting unset: every coverage is recorded SETTING_NOT_SET, the MDs get custody.settingsMissing; a re-run the same day adds nothing', async () => {
    const r = await runInsuranceCheck(t.db, at('2026-12-01'));
    expect(r.checkDate).toBe('2026-12-01');
    expect(r.rows.map((x) => [x.coverageKey, x.status]).sort()).toEqual([[LOCKER(), 'SETTING_NOT_SET'], [BRANCH_TRANSIT(), 'SETTING_NOT_SET']].sort());
    expect(await open('custody.settingsMissing:insurance.check')).toMatchObject([{ assigneeRole: 'MD', kind: 'custody.settingsMissing' }]);
    const rows = await rowsOn('2026-12-01');
    expect(rows).toHaveLength(2);
    expect(rows.every((x) => x.heldValuePaise === null && x.valuationBasis === null && x.triggerKind === 'DAILY')).toBe(true);
    expect(rows.find((x) => x.coverageKey === LOCKER())!.heldNetMg).toBe(10_000);
    const again = await runInsuranceCheck(t.db, at('2026-12-01'));
    expect(again.raised).toBe(0);
    expect(await rowsOn('2026-12-01')).toHaveLength(2);
  });

  it('no policy: the gold in the locker and on the road is reported as not covered (an item per coverage)', async () => {
    await saveSetting(t.db, 'insurance.check', { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null });
    const r = await runInsuranceCheck(t.db, at('2026-12-02'));
    expect(await open('custody.settingsMissing:insurance.check')).toEqual([]); // closed once set
    expect(r.rows.map((x) => x.status)).toEqual(['NO_POLICY', 'NO_POLICY']);
    expect(await open(`insurance.noPolicy:${LOCKER()}`)).toMatchObject([{ params: { coverage: 'Locker 1 (L1) · HO branch' } }]);
    expect(await open(`insurance.noPolicy:${BRANCH_TRANSIT()}`)).toHaveLength(1);
    const [row] = (await rowsOn('2026-12-02')).filter((x) => x.coverageKey === LOCKER());
    expect(row).toMatchObject({ heldValuePaise: 6_000_000n, rateDate: '2026-11-28', coverPaise: null, valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE' });
  });

  it('held = cover → OK; transit cover below the gold on the road → EXCEEDS_COVER; cleared items close', async () => {
    const { policyId } = await policy({ coverPaise: '6000000' }); // = 6_000_000 held
    await policy({ scope: 'IN_TRANSIT', locationIds: null, coverPaise: '500000' }); // all branches, < 600_000
    const r = await runInsuranceCheck(t.db, at('2026-12-03'));
    expect(Object.fromEntries(r.rows.map((x) => [x.coverageKey, x.status]))).toEqual({ [LOCKER()]: 'OK', TRANSIT: 'EXCEEDS_COVER' });
    expect(await open(`insurance.exceedsCover:TRANSIT`)).toMatchObject([{ params: { coverage: 'Gold in transit (all branches)' } }]);
    expect(await open(`insurance.noPolicy:${LOCKER()}`)).toEqual([]);
    expect(await open(`insurance.noPolicy:${BRANCH_TRANSIT()}`)).toEqual([]);
    // cover + 1 paisa short: replace the locker policy with 5_999_999 → held 6_000_000 > cover.
    await policy({ coverPaise: '5999999', replacesPolicyId: policyId });
    const r2 = await runInsuranceCheck(t.db, at('2026-12-04'));
    expect(r2.rows.find((x) => x.coverageKey === LOCKER())!.status).toBe('EXCEEDS_COVER');
    expect(await open(`insurance.exceedsCover:${LOCKER()}`)).toHaveLength(1);
  });

  it('expiry window: a policy ending within the warning days raises insurance.expiring; a saved renewal clears it', async () => {
    // Counter 1 gets gold and a policy ending 20 Dec: 2026-12-20 − 2026-12-05 = 15 ≤ 30 days.
    const B = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 500 }] });
    const { policyId } = await policy({ locationIds: [w.counter1], coverPaise: '10000000', validTo: '2026-12-20', policyNo: 'EXP-1' });
    const r = await runInsuranceCheck(t.db, at('2026-12-05'));
    expect(r.rows.find((x) => x.coverageKey === `LOCATION:${w.counter1}`)!.status).toBe('EXPIRING');
    expect(await open(`insurance.expiring:${policyId}`)).toMatchObject([{ params: { policyNo: 'EXP-1', date: '20 Dec 2026' } }]);
    await policy({ locationIds: [w.counter1], coverPaise: '10000000', validFrom: '2026-12-21', validTo: '2027-12-20', policyNo: 'EXP-2' });
    const r2 = await runInsuranceCheck(t.db, at('2026-12-06'));
    expect(r2.rows.find((x) => x.coverageKey === `LOCATION:${w.counter1}`)!.status).toBe('OK');
    expect(await open(`insurance.expiring:${policyId}`)).toEqual([]);
    expect(B.lotId).toBeTruthy();
  });

  it('the optional early warning is recorded as a flag (held × 100 ≥ cover × percent)', async () => {
    await saveSetting(t.db, 'insurance.check', { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: 90 });
    // Counter 1: 500 mg → 300_000 paise held against 10_000_000 cover: 3 % → no warning. Locker: above the cover.
    await runInsuranceCheck(t.db, at('2026-12-07'));
    const rows = await rowsOn('2026-12-07');
    expect(rows.find((x) => x.coverageKey === `LOCATION:${w.counter1}`)!.details).toMatchObject({ earlyWarning: false });
    expect(rows.find((x) => x.coverageKey === LOCKER())!.details).toMatchObject({ earlyWarning: true, exceedsCover: true });
  });

  it('one lot that cannot be valued never hides a breach the valued lots prove (I2); below the cover it stays NO_RATE', async () => {
    // Locker 1 (cover 5_999_999 since 4 Dec): A is valued 6_000_000; E is a lot whose reference was corrected (jewels 1.000 g of
    // 916, reference 1.100 g) → not split by purity, so not valued. The valued part alone, 6_000_000 > 5_999_999 → above the cover.
    const E = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 1_000 }], referenceNetMg: 1_100 });
    await moveTo(t.db, w, E.lotId, { locker: w.locker1 });
    // Counter 1 (cover 10_000_000): B 500 mg → 300_000 valued; F 1.000 g of 999 has no approved rate → 300_000 ≤ cover: unknown.
    await bookLot(t.db, w, { jewels: [{ purity: 999, net: 1_000 }] });
    await runInsuranceCheck(t.db, at('2026-12-08'));
    const rows = await rowsOn('2026-12-08');
    const locker = rows.find((x) => x.coverageKey === LOCKER())!;
    expect(locker).toMatchObject({ status: 'EXCEEDS_COVER', heldValuePaise: null, heldNetMg: 11_100, coverPaise: 5_999_999n });
    expect(locker.details).toMatchObject({ exceedsCover: true, valuedPaise: '6000000', unvaluedLots: 1, unvalued: { REFERENCE_CORRECTED: 1 } });
    expect(await open(`insurance.exceedsCover:${LOCKER()}`)).toHaveLength(1);
    // The unvalued part is still reported.
    const [blocked] = await open(`insurance.checkBlocked:${LOCKER()}`);
    expect(blocked!.params).toMatchObject({ reason: expect.stringContaining('corrected') });
    const counter = rows.find((x) => x.coverageKey === COUNTER())!;
    expect(counter).toMatchObject({ status: 'NO_RATE', heldValuePaise: null, heldNetMg: 1_500 });
    expect(counter.details).toMatchObject({ exceedsCover: false, valuedPaise: '300000', unvaluedLots: 1, unvalued: { NO_APPROVED_RATE: 1 } });
    const [item] = await open(`insurance.checkBlocked:${COUNTER()}`);
    expect(item!.params).toMatchObject({ reason: expect.stringContaining('no approved gold rate') });
    expect(await open(`insurance.exceedsCover:${COUNTER()}`)).toEqual([]); // unknown, so not claimed
  });

  it('valuation basis BOOKING_RATE: the appraisal’s rates; a lot without them cannot be valued; an open item’s reason follows the cause (m3)', async () => {
    await saveSetting(t.db, 'insurance.check', { valuationBasis: 'METAL_VALUE_BOOKING_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null });
    await runInsuranceCheck(t.db, at('2026-12-09'));
    const rows = await rowsOn('2026-12-09');
    // Transit: C was booked at 600_000 / g → 600_000 paise. Locker: A booked at 600_000 / g → 6_000_000 > 5_999_999 although E
    // has no booking rate → above the cover.
    expect(rows.find((x) => x.coverageKey === 'TRANSIT')).toMatchObject({ heldValuePaise: 600_000n, rateDate: null, status: 'EXCEEDS_COVER' });
    expect(rows.find((x) => x.coverageKey === LOCKER())).toMatchObject({ status: 'EXCEEDS_COVER', heldValuePaise: null });
    expect(rows.find((x) => x.coverageKey === LOCKER())!.details).toMatchObject({ valuedPaise: '6000000', unvalued: { NO_BOOKING_RATE: 1 } });
    // Counter 1: B and F were booked without rates → nothing valued; the open item now names the booking rate, not the approved rate.
    expect(rows.find((x) => x.coverageKey === COUNTER())).toMatchObject({ status: 'NO_RATE' });
    const [item] = await open(`insurance.checkBlocked:${COUNTER()}`);
    expect(item!.params).toMatchObject({ reason: expect.stringContaining('booking rate') });
    expect(String((item!.params as Record<string, unknown>).reason)).not.toContain('approved gold rate');
  });

  it('valuation basis LOAN_PRINCIPAL_OUTSTANDING: the open loan’s principal (deriveLoanBalances)', async () => {
    await saveSetting(t.db, 'insurance.check', { valuationBasis: 'LOAN_PRINCIPAL_OUTSTANDING', expiryWarningDays: 30, earlyWarningPercentOfCover: null });
    await t.db.insert(loanEvents).values({ loanId: C.loanId!, seq: 1, kind: 'DISBURSAL', eventDate: '2026-11-28', principalPaise: 450_000n, interestPaise: 0n, payload: {} });
    await runInsuranceCheck(t.db, at('2026-12-10'));
    // C's loan: ₹4,500 disbursed, nothing repaid → 450_000 held vs 500_000 transit cover → OK.
    expect((await rowsOn('2026-12-10')).find((x) => x.coverageKey === 'TRANSIT')).toMatchObject({ heldValuePaise: 450_000n, status: 'OK' });
    expect(await open('insurance.exceedsCover:TRANSIT')).toEqual([]);
    await saveSetting(t.db, 'insurance.check', { valuationBasis: 'METAL_VALUE_LATEST_APPROVED_RATE', expiryWarningDays: 30, earlyWarningPercentOfCover: null });
  });

  it('a withdrawn policy no longer covers: its gold is reported as not covered again', async () => {
    const live = await insuranceComparisonNow(t.db, w.md.actor, at('2026-12-11'));
    const transitPolicies = live.rows.find((x) => x.key === 'TRANSIT')!.policyNos;
    expect(transitPolicies).toHaveLength(1);
    const { listPolicies } = await import('./insurance');
    const p = (await listPolicies(t.db, w.md.actor)).find((x) => x.scope === 'IN_TRANSIT' && x.status === 'ACTIVE')!;
    await withdrawPolicy(t.db, w.md.actor, { policyId: p.id, reason: 'Lapsed, not renewed' });
    const r = await runInsuranceCheck(t.db, at('2026-12-11'));
    expect(r.rows.find((x) => x.coverageKey === BRANCH_TRANSIT())!.status).toBe('NO_POLICY');
    expect(await open('insurance.exceedsCover:TRANSIT')).toEqual([]);
  });

  it('the live comparison (insurance.view) matches the check and writes nothing', async () => {
    const before = (await t.db.select().from(insuranceChecks)).length;
    const live = await insuranceComparisonNow(t.db, w.accounts.actor, at('2026-12-11'));
    expect(live.setting).toBe('SET');
    expect(live.rows.find((x) => x.key === BRANCH_TRANSIT())).toMatchObject({ status: 'NO_POLICY', heldNetMg: 1_000, heldValuePaise: 600_000n, unvaluedLots: 0 });
    // The valued part and the lots not valued travel with a row that has no full value (the screen shows "at least").
    expect(live.rows.find((x) => x.key === LOCKER())).toMatchObject({
      status: 'EXCEEDS_COVER', heldValuePaise: null, valuedPaise: 6_000_000n, unvaluedLots: 1, unvalued: { REFERENCE_CORRECTED: 1 },
    });
    expect((await t.db.select().from(insuranceChecks)).length).toBe(before);
    await expect(insuranceComparisonNow(t.db, w.banker.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('checkTransitCover (after a runner pickup; alert only)', () => {
  it('records a PICKUP check for the transit coverage of that branch and raises the item; never throws', async () => {
    await policy({ scope: 'IN_TRANSIT', locationIds: null, branchId: w.b1, coverPaise: '100000', policyNo: 'TR-B1' });
    const [h] = await t.db.select({ id: custodyHandovers.id, ref: custodyHandovers.ref }).from(custodyHandovers)
      .where(and(eq(custodyHandovers.lotId, C.lotId), eq(custodyHandovers.toKind, 'STAFF')));
    await t.db.transaction(async (tx) => { await checkTransitCover(tx, { handoverId: h!.id, now: at('2026-12-12') }); });
    const rows = (await rowsOn('2026-12-12')).filter((x) => x.triggerKind === 'PICKUP');
    expect(rows).toMatchObject([{ coverageKey: BRANCH_TRANSIT(), triggerRef: h!.ref, status: 'EXCEEDS_COVER', heldValuePaise: 600_000n, coverPaise: 100_000n }]);
    expect(await open(`insurance.exceedsCover:${BRANCH_TRANSIT()}`)).toHaveLength(1);
    // Once per hand-over; an unknown hand-over or one that did not put gold on the road is ignored.
    await t.db.transaction(async (tx) => { await checkTransitCover(tx, { handoverId: h!.id, now: at('2026-12-12') }); });
    expect((await rowsOn('2026-12-12')).filter((x) => x.triggerKind === 'PICKUP')).toHaveLength(1);
    await t.db.transaction(async (tx) => { await checkTransitCover(tx, { handoverId: '00000000-0000-4000-8000-000000000999' }); });
    const [toLocker] = await t.db.select({ id: custodyHandovers.id }).from(custodyHandovers)
      .where(and(eq(custodyHandovers.lotId, A.lotId), eq(custodyHandovers.toKind, 'LOCATION')));
    await t.db.transaction(async (tx) => { await checkTransitCover(tx, { handoverId: toLocker!.id, now: at('2026-12-12') }); });
    expect((await rowsOn('2026-12-12')).filter((x) => x.triggerKind === 'PICKUP')).toHaveLength(1);
  });
  it('an all-branch transit policy in force: the pickup check counts every branch’s gold on the road (I4 reads only what it needs)', async () => {
    // Y: 2.000 g of 916 with a runner for branch 2 → 2_000 × 600_000 ÷ 1000 = 1_200_000; with C (600_000) → 1_800_000 > 1_000_000.
    const Y = await bookLot(t.db, w, { jewels: [{ purity: 916, net: 2_000 }], bookingRates: { 916: rate916 }, branch: 'b2' });
    await moveTo(t.db, w, Y.lotId, 'RUNNER');
    await policy({ scope: 'IN_TRANSIT', locationIds: null, coverPaise: '1000000', policyNo: 'TR-ALL' });
    const [h] = await t.db.select({ id: custodyHandovers.id }).from(custodyHandovers)
      .where(and(eq(custodyHandovers.lotId, C.lotId), eq(custodyHandovers.toKind, 'STAFF')));
    await t.db.transaction(async (tx) => { await checkTransitCover(tx, { handoverId: h!.id, now: at('2026-12-13') }); });
    const rows = (await rowsOn('2026-12-13')).filter((x) => x.triggerKind === 'PICKUP');
    expect(rows.find((x) => x.coverageKey === 'TRANSIT')).toMatchObject({ heldNetMg: 3_000, heldValuePaise: 1_800_000n, coverPaise: 1_000_000n, status: 'EXCEEDS_COVER' });
    // Branch 1's own transit coverage still holds only branch 1's gold on the road.
    expect(rows.find((x) => x.coverageKey === BRANCH_TRANSIT())).toMatchObject({ heldNetMg: 1_000, heldValuePaise: 600_000n });
  });
  it('a failure inside never undoes the pickup: the caller’s transaction commits and the MDs are told', async () => {
    await t.db.transaction(async (tx) => {
      await checkTransitCover(tx, { handoverId: 'not-a-uuid' });
      // The caller's own write (H, 3b integration: a neutral row — 3b's loan-event guards refuse a PAYMENT without its payload).
      await tx.insert(settings).values({ key: 'test.pickupCallerWrite', version: 1, value: 'kept' });
    });
    expect(await t.db.select().from(settings).where(eq(settings.key, 'test.pickupCallerWrite'))).toHaveLength(1);
    expect(await open('insurance.checkBlocked:PICKUP')).toHaveLength(1);
  });
});
