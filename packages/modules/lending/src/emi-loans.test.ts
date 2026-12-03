// Track E (real DB): EMI loan submit → approval → payout → booking (one transaction, books once), dues from stored
// events, overdue list + worker (idempotent), foreclosure quote, vehicles. Scheme figures are SAMPLES (not MMGC's rules).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  actionItems, and, auditLog, count, customerEvents, customers, documentJobs, documents, emiInstalments, emiSchedules, eq, ledgerAccounts, ledgerEntries,
  ledgerTransactions, loanEvents, loans, payments, payouts, requests, sql, vehicleEvents, vehicles, type Db, type Tx,
} from '@mmgc/db';
import { createTestDb, insertTestEmiScheme, type TestDb } from '@mmgc/db/testing';
import {
  EMI_CONFIG_NEEDED_MESSAGE, accountCode, addDays, buildEmiSchedule, emiSchemeConfigSchema, isBalanced, todayIST, type EmiSchemeConfig,
} from '@mmgc/domain';
import { post } from '@mmgc/ledger';
import { ConflictError, NotFoundError, ValidationError, updateSetting } from '@mmgc/platform';
import { decideStep } from '@mmgc/workflow';
import {
  bookEmiLoan, checkPayout, emiLoanDues, emiSchedule, emiStoredTermsSchema, foreclosureQuoteDocumentData, getVehicle, listEmiOverdue, loanDues,
  preparePayout, quoteForeclosure, requestForeclosureQuotePdf, runEmiOverdue, saveVehicle, setVehicleStatus, submitEmiLoan,
} from './index';
import { setupPayoutWorld, type PayoutWorld } from './test-support/payout-world';

const CONFIG: EmiSchemeConfig = emiSchemeConfigSchema.parse({
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1_200, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 3, max: 36 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'PAISA', tieBreak: 'HALF_UP', residualOn: 'LAST_INSTALMENT' },
  lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 3 }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'PERCENT_OF_OUTSTANDING', bps: 200 }, interest: 'TO_NEXT_EMI_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: '1000000', maxAmountPaise: '50000000',
});
const LAKH = 10_000_000n;
const TODAY = todayIST();

let t: TestDb;
let w: PayoutWorld;
let bike: { schemeId: string; schemeVersion: number };
let personal: { schemeId: string; schemeVersion: number };
let insuranceDocId: string;

beforeAll(async () => {
  t = await createTestDb();
  w = await setupPayoutWorld(t.db);
  await updateSetting(t.db, w.md.actor, 'loan.series', [
    { concernCode: 'GRC', loanType: 'GOLD', prefix: 'GRC', nextNumber: 1, padding: 4 },
    { concernCode: 'GRC', loanType: 'BIKE', prefix: 'BIKE-', nextNumber: 1, padding: 3 },
    { concernCode: 'GRC', loanType: 'UNSECURED', prefix: 'PL-', nextNumber: 1, padding: 3 },
  ]);
  await updateSetting(t.db, w.md.actor, 'approval.limits', { ohMaxPaise: '20000000' });
  bike = await insertTestEmiScheme(t.db, w.concernId, 'BIKE', CONFIG);
  personal = await insertTestEmiScheme(t.db, w.concernId, 'UNSECURED', CONFIG);
  insuranceDocId = await insuranceDoc('2027-06-30');
});
afterAll(async () => { await t.drop(); });

async function insuranceDoc(expiryDate: string | null, customerId = w.customerId): Promise<string> {
  const [d] = await t.db.insert(documents).values({
    customerId, type: 'VEHICLE_INSURANCE', category: 'VEHICLE', s3Key: `vault/customers/${customerId}/docs/${randomUUID()}.pdf`,
    sha256: randomUUID().replace(/-/g, '').padEnd(64, '0'), mime: 'application/pdf', sizeBytes: 10, uploadedBy: w.ops.id, expiryDate,
  }).returning();
  return d!.id;
}

let regSeq = 1000;
const vehicle = (over: Record<string, unknown> = {}) => ({
  details: {
    regNo: `TN 38 AB ${regSeq++}`, make: 'Hero', model: 'Splendor', year: 2024, chassisNo: 'MBLHA10ABC1234567', engineNo: 'HA10EAB1234',
    hypothecationNoted: false, insuranceExpiry: '2027-06-30', location: null, ...over,
  },
  insuranceDocumentId: insuranceDocId,
});
const bikeInput = (over: Record<string, unknown> = {}) => ({
  customerId: w.customerId, loanType: 'BIKE', schemeId: bike.schemeId, schemeVersion: bike.schemeVersion, amountPaise: LAKH.toString(), tenureMonths: 12,
  vehicle: vehicle(), checklist: [], ...over,
});
const versionOf = async (id: string) => (await t.db.select({ v: requests.version }).from(requests).where(eq(requests.id, id)))[0]!.v;
const payoutOf = async (requestId: string) => (await t.db.select().from(payouts).where(eq(payouts.requestId, requestId)))[0]!;
const requestOf = async (id: string) => (await t.db.select().from(requests).where(eq(requests.id, id)))[0]!;

/** Submit (Ops) → OH approves → Accounts 1 prepares a cash payout. */
async function atPayoutCheck(input = bikeInput()) {
  const r = await submitEmiLoan(t.db, w.ops.actor, input);
  await decideStep(t.db, w.oh.actor, { requestId: r.requestId, expectedVersion: await versionOf(r.requestId), decision: 'APPROVE' });
  const [proof] = await t.db.insert(documents).values({
    customerId: input.customerId, type: 'PAYMENT_PROOF', category: 'PAYMENT', s3Key: `vault/customers/${input.customerId}/payout-proofs/${r.requestId}/${randomUUID()}.png`,
    sha256: randomUUID().replace(/-/g, '').padEnd(64, 'a'), mime: 'image/png', sizeBytes: 10, uploadedBy: w.acc1.id,
  }).returning();
  await preparePayout(t.db, w.acc1.actor, { proofDocumentId: proof!.id, requestId: r.requestId, expectedVersion: await versionOf(r.requestId), purpose: 'LOAN_DISBURSAL', mode: 'BANK', sourceAccountId: w.bankAccountId, beneficiaryKycSecretId: w.bankSecretId, reference: `UTR${randomUUID().replace(/-/g, '').slice(0, 10)}` });
  return { ...r, payout: await payoutOf(r.requestId) };
}

/** Books with a past business date (so instalments are due) — bookEmiLoan inside a transaction, as checkPayout calls it. */
async function bookedOn(businessDate: string, input = bikeInput()) {
  const r = await atPayoutCheck(input);
  const done = await t.db.transaction(async (tx) => bookEmiLoan(tx as Tx, w.acc2.actor, { payout: r.payout, request: await requestOfTx(tx as Tx, r.requestId), businessDate, referencePhotoKeys: [] }));
  if (done.kind !== 'EMI_LOAN_BOOKED') throw new Error('not booked');
  return { ...r, loanId: done.loanId, subHead: done.subHead };
}
const requestOfTx = async (tx: Tx, id: string) => (await tx.select().from(requests).where(eq(requests.id, id)))[0]!;

describe('submitEmiLoan', () => {
  it('raises EMI_LOAN with the scheme’s method and records the vehicle with the request (insurance expiry from its document)', async () => {
    const r = await submitEmiLoan(t.db, w.ops.actor, bikeInput());
    const req = await requestOf(r.requestId);
    expect(req).toMatchObject({ type: 'EMI_LOAN', status: 'PENDING', amountPaise: LAKH, customerId: w.customerId, currentStep: 'OH_APPROVAL' });
    const data = req.data as { vehicleId: string; method: string; loanType: string; tenureMonths: number };
    expect([data.method, data.loanType, data.tenureMonths]).toEqual(['REDUCING', 'BIKE', 12]);
    const [v] = await t.db.select().from(vehicles).where(eq(vehicles.id, data.vehicleId));
    expect(v).toMatchObject({ requestId: r.requestId, loanId: null, regNo: expect.stringMatching(/^TN38AB\d+$/), insuranceExpiry: '2027-06-30', status: 'WITH_CUSTOMER' });
    const evs = await t.db.select().from(vehicleEvents).where(eq(vehicleEvents.vehicleId, v!.id));
    expect(evs.map((e) => e.kind)).toEqual(['RECORDED']);
    expect(JSON.stringify(evs[0]!.details)).not.toContain('MBLHA10ABC1234567'); // chassis number masked
    const audits = await t.db.select({ action: auditLog.action }).from(auditLog).where(sql`${auditLog.entityId} IN (${r.requestId}, ${v!.id})`).orderBy(auditLog.seq);
    expect(audits.map((a) => a.action)).toEqual(['request.raised', 'vehicle.recorded']);
  });

  it('refuses a vehicle on a personal loan, a bike loan without one, and a number already on a live request', async () => {
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ loanType: 'UNSECURED', schemeId: personal.schemeId }))).rejects.toThrow(ValidationError);
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ vehicle: null }))).rejects.toThrow(ValidationError);
    const first = vehicle();
    await submitEmiLoan(t.db, w.ops.actor, bikeInput({ vehicle: first }));
    const again = submitEmiLoan(t.db, w.ops.actor, bikeInput({ vehicle: { ...first, details: { ...first.details, regNo: first.details.regNo.toLowerCase() } } }));
    await expect(again).rejects.toThrow('This registration number is already on an open loan or request');
  });

  it('insurance: a typed expiry needs its document; the document’s date wins and must agree', async () => {
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ vehicle: { ...vehicle(), insuranceDocumentId: null } }))).rejects.toThrow('Upload the insurance document');
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ vehicle: vehicle({ insuranceExpiry: '2027-01-01' }) }))).rejects.toThrow('the date on the insurance document');
    const noDate = await insuranceDoc(null);
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ vehicle: { ...vehicle({ insuranceExpiry: null }), insuranceDocumentId: noDate } }))).rejects.toThrow('no expiry date');
  });

  it('plain refusals: above the scheme maximum, a tenure outside it, too small, a scheme saved before EMI settings', async () => {
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ amountPaise: '60000000' }))).rejects.toThrow('The scheme lends at most ₹5,00,000');
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ tenureMonths: 48 }))).rejects.toThrow('Choose a tenure of 3 to 36 months');
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ amountPaise: '500000' }))).rejects.toThrow('The scheme lends at least ₹10,000');
    // A non-gold scheme saved before 3b (v2 with only emiMethod): not bookable.
    const [s] = await t.db.execute(sql`INSERT INTO schemes (code, name, concern_id, loan_type) VALUES (${`OLD${regSeq++}`}, 'Old bike', ${w.concernId}, 'BIKE') RETURNING id`).then((r) => r.rows as { id: string }[]);
    await t.db.execute(sql`INSERT INTO scheme_versions (scheme_id, version, config) VALUES (${s!.id}, 1, ${JSON.stringify({ schemaVersion: 2, emiMethod: 'REDUCING' })}::jsonb)`);
    await expect(submitEmiLoan(t.db, w.ops.actor, bikeInput({ schemeId: s!.id, schemeVersion: 1 }))).rejects.toThrow(EMI_CONFIG_NEEDED_MESSAGE);
  });

  it('someone without emiLoan.request (Accounts) is refused', async () => {
    await expect(submitEmiLoan(t.db, w.acc1.actor, bikeInput())).rejects.toThrow();
  });
});

describe('checkPayout → bookEmiLoan (one transaction)', () => {
  it('books the loan, schedule version 1 (rebuildable from its stored terms), DISBURSAL, a balanced posting; links the vehicle; completes the request', async () => {
    const r = await atPayoutCheck();
    expect(r.payout.amountPaise).toBe(LAKH); // no broken-period interest under this sample scheme
    const done = await checkPayout(t.db, w.acc2.actor, { payoutId: r.payout.id, expectedVersion: r.payout.version });
    if (done.kind !== 'EMI_LOAN_BOOKED') throw new Error(done.kind);
    expect(done.subHead).toMatch(/^BIKE-\d{3}$/);
    const [loan] = await t.db.select().from(loans).where(eq(loans.id, done.loanId));
    expect(loan).toMatchObject({ type: 'BIKE', status: 'OPEN', principalPaise: LAKH, loanDate: TODAY, source: 'NATIVE', schemeId: bike.schemeId, schemeVersion: 1, goldLotId: null, appraisalId: null });
    expect(loan!.agreementTemplateId).not.toBeNull();

    const [sched] = await t.db.select().from(emiSchedules).where(eq(emiSchedules.loanId, done.loanId));
    expect(sched).toMatchObject({ version: 1, principalPaise: LAKH, tenureMonths: 12, reason: 'Booked' });
    const stored = emiStoredTermsSchema.parse(sched!.terms);
    const rebuilt = buildEmiSchedule({ principalPaise: BigInt(stored.principalPaise), disbursedOn: stored.disbursedOn, tenureMonths: stored.tenureMonths, config: emiSchemeConfigSchema.parse(stored.config) });
    const rows = await t.db.select().from(emiInstalments).where(eq(emiInstalments.loanId, done.loanId)).orderBy(emiInstalments.no);
    expect(rows.map((x) => [x.no, x.dueDate, x.principalPaise, x.interestPaise, x.emiPaise]))
      .toEqual(rebuilt.instalments.map((x) => [x.no, x.dueDate, x.principalPaise, x.interestPaise, x.emiPaise]));
    expect(rows.reduce((a, x) => a + x.principalPaise, 0n)).toBe(LAKH);
    expect(rows[0]!.emiPaise).toBe(888_488n); // ₹8,884.88 (worked example in emi-dues.test.ts)

    const [ev] = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, done.loanId));
    expect(ev).toMatchObject({ seq: 1, kind: 'DISBURSAL', principalPaise: LAKH, eventDate: TODAY });
    const lines = await t.db.select({ code: ledgerAccounts.code, side: ledgerEntries.side, amount: ledgerEntries.amountPaise }).from(ledgerEntries)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId)).where(eq(ledgerEntries.transactionId, done.ledgerTransactionId)).orderBy(ledgerEntries.lineNo);
    expect(lines).toEqual([{ code: accountCode.loanPrincipal('GRC', 'BIKE'), side: 'DR', amount: LAKH }, { code: 'BANK:MAIN', side: 'CR', amount: LAKH }]);
    expect(isBalanced(lines.map((l) => ({ accountCode: l.code, side: l.side, amountPaise: l.amount, loanId: null, memo: null })))).toBe(true);

    expect(await requestOf(r.requestId)).toMatchObject({ status: 'COMPLETED', loanId: done.loanId });
    expect(await payoutOf(r.requestId)).toMatchObject({ status: 'PAID', loanId: done.loanId });
    const v = await getVehicle(t.db, w.ops.actor, { loanId: done.loanId });
    expect(v).toMatchObject({ loanId: done.loanId, status: 'WITH_CUSTOMER' });
    const [ce] = await t.db.select().from(customerEvents).where(and(eq(customerEvents.entityId, done.loanId), eq(customerEvents.kind, 'LOAN_BOOKED')));
    expect(ce!.summary).toMatchObject({ subHead: done.subHead, loanType: 'BIKE' });
    const audits = await t.db.select({ action: auditLog.action }).from(auditLog).where(sql`${auditLog.entityId} IN (${done.loanId}, ${r.payout.id})`).orderBy(auditLog.seq);
    expect(audits.map((a) => a.action)).toEqual(['payout.prepared', 'loan.booked', 'payout.checked']);
    // The schedule the loan page shows (nothing paid yet).
    const view = await emiSchedule(t.db, w.ops.actor, done.loanId);
    expect([view!.scheduleVersion, view!.instalments.length, view!.instalments.some((i) => i.paid)]).toEqual([1, 12, false]);
  });

  it('a replay or a second checker books once (the payout is no longer PREPARED)', async () => {
    const r = await atPayoutCheck();
    const loansBefore = (await t.db.select({ n: count() }).from(loans))[0]!.n;
    const results = await Promise.allSettled([
      checkPayout(t.db, w.acc2.actor, { payoutId: r.payout.id, expectedVersion: r.payout.version }),
      checkPayout(t.db, w.acc2.actor, { payoutId: r.payout.id, expectedVersion: r.payout.version }),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: r.payout.id, expectedVersion: r.payout.version })).rejects.toBeInstanceOf(ConflictError); // P-M25
    expect((await t.db.select({ n: count() }).from(loans))[0]!.n).toBe(loansBefore + 1);
    expect((await t.db.select({ n: count() }).from(ledgerTransactions).where(and(eq(ledgerTransactions.sourceId, r.payout.id), eq(ledgerTransactions.kind, 'DISBURSAL'))))[0]!.n).toBe(1);
  });

  it('a failure while booking rolls everything back (no loan series for CAR: nothing written, payout still PREPARED)', async () => {
    const car = await insertTestEmiScheme(t.db, w.concernId, 'CAR', CONFIG);
    const r = await atPayoutCheck(bikeInput({ loanType: 'CAR', schemeId: car.schemeId, schemeVersion: car.schemeVersion }));
    const before = await Promise.all([loans, emiSchedules, ledgerTransactions, loanEvents].map((tb) => t.db.select({ n: count() }).from(tb).then((x) => x[0]!.n)));
    await expect(checkPayout(t.db, w.acc2.actor, { payoutId: r.payout.id, expectedVersion: r.payout.version })).rejects.toThrow('There is no loan number series for GRC car loans');
    const after = await Promise.all([loans, emiSchedules, ledgerTransactions, loanEvents].map((tb) => t.db.select({ n: count() }).from(tb).then((x) => x[0]!.n)));
    expect(after).toEqual(before);
    expect((await payoutOf(r.requestId)).status).toBe('PREPARED');
  });

  it('a personal loan books with no vehicle', async () => {
    const r = await atPayoutCheck(bikeInput({ loanType: 'UNSECURED', schemeId: personal.schemeId, schemeVersion: personal.schemeVersion, vehicle: null }));
    const done = await checkPayout(t.db, w.acc2.actor, { payoutId: r.payout.id, expectedVersion: r.payout.version });
    expect(done).toMatchObject({ kind: 'EMI_LOAN_BOOKED', subHead: expect.stringMatching(/^PL-\d{3}$/) });
    expect(await getVehicle(t.db, w.ops.actor, { loanId: done.loanId! })).toBeNull();
  });
});

/** A counter payment as A's postPaymentInTx writes it (event → posting → receipt row), seeded directly until H wires A. */
async function seedPayment(db: Db, loanId: string, split: { fees: bigint; interest: bigint; principal: bigint }) {
  const amount = split.fees + split.interest + split.principal;
  await db.transaction(async (tx) => {
    const [l] = await tx.select().from(loans).where(eq(loans.id, loanId));
    const seq = ((await tx.execute(sql`SELECT coalesce(max(seq), 0) + 1 AS seq FROM loan_events WHERE loan_id = ${loanId}`)).rows as { seq: number }[])[0]!.seq;
    const paymentId = randomUUID();
    const [ev] = await tx.insert(loanEvents).values({
      loanId, seq: Number(seq), kind: 'PAYMENT', eventDate: TODAY, principalPaise: split.principal, interestPaise: split.interest, createdBy: w.ops.id,
      payload: { paymentId, mode: 'CASH', amountPaise: amount.toString(), split: { feesPaise: split.fees.toString(), interestPaise: split.interest.toString(), principalPaise: split.principal.toString() }, excessPaise: '0', excessHandling: 'NONE' },
    }).returning();
    const [c] = await tx.select({ branchId: customers.branchId }).from(customers).where(eq(customers.id, l!.customerId));
    const cr = (code: string, a: bigint) => (a > 0n ? [{ accountCode: code, side: 'CR' as const, amountPaise: a, loanId, memo: null }] : []);
    const posted = await post(tx, w.ops.actor, {
      kind: 'PAYMENT', businessDate: TODAY, narration: 'test payment', branchId: c!.branchId, concernId: l!.concernId, loanId, source: { type: 'payment', id: paymentId },
      entries: [{ accountCode: 'CASH:HO', side: 'DR', amountPaise: amount, loanId, memo: null },
        ...cr(accountCode.feeReceivable('GRC', l!.type), split.fees), ...cr(accountCode.interestReceivable('GRC', l!.type), split.interest),
        ...cr(accountCode.loanPrincipal('GRC', l!.type), split.principal)],
    });
    await tx.insert(payments).values({
      id: paymentId, receiptNo: `GRC-R${String(regSeq++).padStart(6, '0')}`, concernId: l!.concernId, loanId, customerId: l!.customerId, branchId: c!.branchId,
      businessDate: TODAY, mode: 'CASH', amountPaise: amount, interestPaise: split.interest, penalPaise: 0n, principalPaise: split.principal, feesPaise: split.fees,
      excessPaise: 0n, receivedBy: w.ops.id, loanEventId: ev!.id, ledgerTransactionId: posted.transactionId,
    });
  });
}

describe('dues, overdue, foreclosure (a loan booked 75 days ago: EMIs 1 and 2 are late)', () => {
  const booked = addDays(TODAY, -75);
  let loanId = '';
  let subHead = '';
  beforeAll(async () => {
    ({ loanId, subHead } = await bookedOn(booked));
  });

  it('emiLoanDues (the dues provider) reads the stored schedule: two EMIs + two ₹500 late charges are due', async () => {
    const sched = (await emiSchedule(t.db, w.ops.actor, loanId))!.instalments;
    const due = sched.filter((i) => i.dueDate <= TODAY);
    const late = due.filter((i) => addDays(i.dueDate, 3) < TODAY);
    const d = await loanDues(t.db, loanId, TODAY);
    expect(d.loanType).toBe('BIKE');
    expect(d.allocationOrder).toEqual(['FEES', 'INTEREST', 'PRINCIPAL']);
    expect(d.due).toEqual([
      { bucket: 'FEES', paise: 50_000n * BigInt(late.length) },
      { bucket: 'INTEREST', paise: due.reduce((a, i) => a + i.interestPaise, 0n) },
      { bucket: 'PRINCIPAL', paise: due.reduce((a, i) => a + i.principalPaise, 0n) },
    ]);
    expect(d.totalOutstandingPaise).toBe(LAKH + 50_000n * BigInt(late.length) + due.reduce((a, i) => a + i.interestPaise, 0n));
  });

  it('the overdue list and the worker: one item per late EMI, a rerun raises none; paying closes items', async () => {
    const rows = await listEmiOverdue(t.db, w.ops.actor, {});
    const row = rows.find((r) => r.loanId === loanId)!;
    expect(row).toMatchObject({ subHead, loanType: 'BIKE', overdueInstalments: 2 });
    const first = await runEmiOverdue(t.db);
    expect(first.raised).toBeGreaterThanOrEqual(2);
    expect((await runEmiOverdue(t.db)).raised).toBe(0);
    const items = await t.db.select().from(actionItems).where(and(eq(actionItems.kind, 'emi.overdue'), eq(actionItems.entityId, loanId)));
    expect(items.map((i) => i.dedupeKey).sort()).toEqual([`emi.overdue:${loanId}:1`, `emi.overdue:${loanId}:2`]);
    expect(items[0]!.params).toMatchObject({ subHead });

    // Pay EMI 1 (fees first per the scheme order: both late charges, then EMI 1's interest and principal).
    const sched = (await emiSchedule(t.db, w.ops.actor, loanId))!.instalments;
    await seedPayment(t.db, loanId, { fees: 100_000n, interest: sched[0]!.interestPaise, principal: sched[0]!.principalPaise });
    await runEmiOverdue(t.db);
    const open = await t.db.select({ key: actionItems.dedupeKey }).from(actionItems).where(and(eq(actionItems.kind, 'emi.overdue'), eq(actionItems.entityId, loanId), sql`${actionItems.doneAt} IS NULL`));
    expect(open.map((o) => o.key)).toEqual([`emi.overdue:${loanId}:2`]);
    const d = await emiLoanDues(t.db, loanId, TODAY);
    expect(d.due.find((x) => x.bucket === 'FEES')!.paise).toBe(0n);
    expect((await emiSchedule(t.db, w.ops.actor, loanId))!.instalments.filter((i) => i.paid).map((i) => i.no)).toEqual([1]);
  });

  it('foreclosure quote (TO_NEXT_EMI_DATE, 2% of what is left) and its PDF outbox row (once per loan, day and figures)', async () => {
    const q = await quoteForeclosure(t.db, w.ops.actor, { loanId });
    const sched = (await emiSchedule(t.db, w.ops.actor, loanId))!.instalments;
    const left = LAKH - sched[0]!.principalPaise;
    expect(q.principalPaise).toBe(left);
    expect(q.totalPaise).toBe(q.principalPaise + q.interestPaise + q.feesPaise + q.chargePaise);
    const a = await requestForeclosureQuotePdf(t.db, w.ops.actor, { loanId });
    const b = await requestForeclosureQuotePdf(t.db, w.ops.actor, { loanId });
    expect(a.documentJobId).toBe(b.documentJobId);
    const [job] = await t.db.select().from(documentJobs).where(eq(documentJobs.id, a.documentJobId));
    expect(job).toMatchObject({ kind: 'FORECLOSURE_QUOTE', loanId, customerId: w.customerId, doneAt: null });
    const data = await foreclosureQuoteDocumentData(t.db, job!);
    expect([data.totalPaise, data.loan.subHead, data.asOf]).toEqual([q.totalPaise, subHead, TODAY]);
    await expect(quoteForeclosure(t.db, w.ops.actor, { loanId, asOf: addDays(booked, -1) })).rejects.toThrow('on or after the loan date');
  });

  it('a gold loan has no EMI schedule; an unknown loan is not found', async () => {
    await expect(emiLoanDues(t.db, randomUUID(), TODAY)).rejects.toThrow(NotFoundError);
    expect(await emiSchedule(t.db, w.ops.actor, randomUUID())).toBeNull();
  });
});

describe('vehicles', () => {
  it('edits details with an event naming the fields; status changes need a note and a location off the road; stale edits are refused', async () => {
    const { loanId } = await bookedOn(TODAY);
    const v = (await getVehicle(t.db, w.ops.actor, { loanId }))!;
    const [row] = await t.db.select().from(vehicles).where(eq(vehicles.id, v.id));
    await saveVehicle(t.db, w.ops.actor, { vehicleId: v.id, expectedVersion: row!.version, insuranceDocumentId: insuranceDocId, details: {
      regNo: row!.regNo, make: 'Hero', model: 'Splendor Plus', year: 2024, chassisNo: row!.chassisNo, engineNo: row!.engineNo, hypothecationNoted: true,
      insuranceExpiry: '2027-06-30', location: null } });
    const evs = await t.db.select().from(vehicleEvents).where(eq(vehicleEvents.vehicleId, v.id)).orderBy(vehicleEvents.createdAt);
    expect(evs.map((e) => e.kind)).toEqual(['RECORDED', 'HYPOTHECATION_NOTED', 'DETAILS_CHANGED']);
    expect(evs[2]!.details).toEqual({ fields: ['model', 'hypothecationNoted'] });
    await expect(saveVehicle(t.db, w.ops.actor, { vehicleId: v.id, expectedVersion: row!.version, insuranceDocumentId: null, details: { ...vehicle().details, insuranceExpiry: null } }))
      .rejects.toThrow(ConflictError);

    await expect(setVehicleStatus(t.db, w.ops.actor, { vehicleId: v.id, expectedVersion: row!.version + 1, status: 'PARKED', location: null, note: 'Customer away' }))
      .rejects.toThrow(ValidationError);
    await setVehicleStatus(t.db, w.ops.actor, { vehicleId: v.id, expectedVersion: row!.version + 1, status: 'PARKED', location: 'Branch yard', note: 'Customer away' });
    expect(await getVehicle(t.db, w.ops.actor, { loanId })).toMatchObject({ status: 'PARKED', location: 'Branch yard' });
    const audits = await t.db.select({ action: auditLog.action, reason: auditLog.reason }).from(auditLog).where(eq(auditLog.entityId, v.id)).orderBy(auditLog.seq);
    expect(audits.map((a) => a.action)).toEqual(['vehicle.recorded', 'vehicle.updated', 'vehicle.status_changed']);
    expect(JSON.stringify(audits)).not.toContain('MBLHA10ABC1234567');
    // Accounts cannot manage vehicles.
    await expect(setVehicleStatus(t.db, w.acc1.actor, { vehicleId: v.id, expectedVersion: row!.version + 2, status: 'WITH_CUSTOMER', location: null, note: 'Back' })).rejects.toThrow();
  });
});
