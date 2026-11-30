import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_SCHEME_CONFIG_V2, createTestDb, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import { complaints, loanEvents, loans } from '@mmgc/db';
import { addDays, loanBalance, parseStoredSchemeConfig, todayIST } from '@mmgc/domain';
import { NotFoundError } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';
import { getCustomer360Header } from './customer360';
import { customerLoanSummaries } from './loan-summaries';
import { getCustomerOverview, listCustomerLoans, loanTypeSplit, sumLoanTypeSplit } from './loans-read';
import { insertCustomer, insertLoan, makeStaffIn, seedBranchRow, seedConcernRow } from './test-fixtures';
import type { CustomerLoanRow } from './types';

let t: TestDb;
let ops: TestStaff;
let opsB2: TestStaff;
let md: TestStaff;
let follow: TestStaff;
let custId: string;
let emptyCustId: string;

beforeAll(async () => {
  t = await createTestDb();
  ops = await makeStaff(t.db, { roles: ['OPERATIONS'] });
  md = await makeStaff(t.db, { roles: ['MD'] });
  follow = await makeStaff(t.db, { roles: ['COLLECTION'], name: 'Dheepak' });
  const b2 = await seedBranchRow(t.db, 'B2');
  opsB2 = await makeStaffIn(t.db, ['OPERATIONS'], b2.id);
  const grc = await seedConcernRow(t.db, 'GRC');
  const max = await seedConcernRow(t.db, 'MAX');
  const c = await insertCustomer(t.db, { branchId: ops.actor.branchId, name: 'Kumar', cid: 'CID0187', legacySno: '12', aadhaarLast4: '2346', phones: ['9876543210', '9123456780'], riskFlags: ['AADHAAR_UNVERIFIED'] });
  custId = c.id;
  emptyCustId = (await insertCustomer(t.db, { branchId: ops.actor.branchId, name: 'Nobody' })).id;
  await insertLoan(t.db, { customerId: custId, concernId: grc.id, type: 'GOLD', subHead: 'GRC 5970', principal: 10_000_000n, pendingPrincipal: 8_000_000n, pendingInterest: 120_050n, legacySno: '12', followByStaffId: follow.id, roiBps: 200, loanDate: '2025-04-01' });
  await insertLoan(t.db, { customerId: custId, concernId: grc.id, type: 'GOLD', subHead: 'GRC 5971', principal: 5_000_000n, pendingPrincipal: 5_000_000n, pendingInterest: 99n });
  await insertLoan(t.db, { customerId: custId, concernId: max.id, type: 'BIKE', subHead: 'MAX578', principal: 6_000_000n, pendingPrincipal: 2_500_000n, pendingInterest: 0n, vehicleNo: 'TN38AB1234', supportStaffId: follow.id });
  await insertLoan(t.db, { customerId: custId, concernId: max.id, type: 'UNSECURED', subHead: 'MAX590', principal: 100_000n, status: 'CLOSED' });
  await t.db.insert(complaints).values([
    { customerId: custId, category: 'SERVICE', description: 'Slow', dueDate: '2026-12-01', createdBy: ops.id },
    { customerId: custId, category: 'GOLD', description: 'Done', dueDate: '2026-12-01', status: 'CLOSED', resolution: 'ok', resolvedBy: ops.id, resolvedAt: new Date(), createdBy: ops.id },
  ]);
});
afterAll(async () => { await t.drop(); });

describe('listCustomerLoans', () => {
  it('returns every loan with its balance derived from loan events, concern and staff names', async () => {
    const rows = await listCustomerLoans(t.db, ops.actor, custId);
    expect(rows.map((r) => r.subHead)).toEqual(['GRC 5970', 'GRC 5971', 'MAX590', 'MAX578']);
    const first = rows[0]!;
    expect(first).toMatchObject({
      concernCode: 'GRC', type: 'GOLD', legacySno: '12', status: 'OPEN', source: 'IMPORT', principalPaise: 10_000_000n,
      roiBpsPerMonth: 200, loanDate: '2025-04-01', followByName: 'Dheepak', supportName: null,
    });
    expect(first.balance).toMatchObject({ principalPaise: 8_000_000n, interestPaise: 120_050n, totalPaise: 8_120_050n, asOf: '2026-11-01', monthsDue: 2, lastPaidPaise: 150_000n });
    const closed = rows.find((r) => r.subHead === 'MAX590')!;
    expect(closed.balance.totalPaise).toBe(0n);
    expect(closed.balance.asOf).toBeNull();
    expect(rows.find((r) => r.subHead === 'MAX578')!.vehicleNo).toBe('TN38AB1234');
  });
  it('is branch-scoped (another branch sees not found) and needs loans.view', async () => {
    await expect(listCustomerLoans(t.db, opsB2.actor, custId)).rejects.toThrow(NotFoundError);
    expect((await listCustomerLoans(t.db, md.actor, custId)).length).toBe(4);
    const it = await makeStaff(t.db, { roles: ['IT_ADMIN'] });
    await expect(listCustomerLoans(t.db, it.actor, custId)).rejects.toThrow(/permission/);
  });
});

describe('a loan whose events cannot be read (e.g. a Stage 3 event kind)', () => {
  it('is flagged with a zero balance instead of failing the whole list', async () => {
    const grc = await seedConcernRow(t.db, 'GRC');
    const c = await insertCustomer(t.db, { branchId: ops.actor.branchId });
    const good = await insertLoan(t.db, { customerId: c.id, concernId: grc.id, type: 'GOLD', subHead: 'GRC 9001', principal: 100n, pendingPrincipal: 100n, pendingInterest: 1n });
    const bad = await insertLoan(t.db, { customerId: c.id, concernId: grc.id, type: 'GOLD', subHead: 'GRC 9002', principal: 200n, pendingPrincipal: 200n, pendingInterest: 2n });
    await t.db.insert(loanEvents).values({ loanId: bad.id, seq: 2, kind: 'PAYMENT', eventDate: '2026-11-10', principalPaise: 0n, interestPaise: 0n });
    const rows = await listCustomerLoans(t.db, ops.actor, c.id);
    expect(rows.find((r) => r.id === good.id)).toMatchObject({ balanceUnreadable: false });
    expect(rows.find((r) => r.id === good.id)!.balance.totalPaise).toBe(101n);
    const b = rows.find((r) => r.id === bad.id)!;
    expect(b.balanceUnreadable).toBe(true);
    expect(b.balance.totalPaise).toBe(0n);
    const o = await getCustomerOverview(t.db, ops.actor, c.id);
    expect(o.outstandingPaise).toBe(100n);
    // Never a silent zero: the overview says how many loans could not be read.
    expect(o.unreadableLoans).toBe(1);
  });
});

describe('one source of loan figures (customers list = Customer 360)', () => {
  it('the list row shows the 360 total due and the same loan counts, for every customer on the page', async () => {
    const ids = [custId, emptyCustId];
    const summaries = await customerLoanSummaries(t.db, ops.actor, ids);
    for (const id of ids) {
      const o = await getCustomerOverview(t.db, ops.actor, id);
      const rows = await listCustomerLoans(t.db, ops.actor, id);
      const s = summaries.get(id) ?? { loans: 0, openLoans: 0, outstandingPaise: 0n, unreadableLoans: 0 };
      expect(s).toEqual({
        loans: rows.length, openLoans: o.openLoans, outstandingPaise: o.outstandingPaise + o.interestDuePaise, unreadableLoans: o.unreadableLoans,
      });
    }
    expect(summaries.get(custId)!.outstandingPaise).toBe(15_620_149n);
  });
});

describe('I3: a booked native loan reads the same everywhere (accrued with its scheme, as of today)', () => {
  it('list, 360 overview and loan rows show the interest engine’s figures; an imported loan without a scheme keeps the sheet’s, marked', async () => {
    const grc = await seedConcernRow(t.db, 'GRC');
    const c = await insertCustomer(t.db, { branchId: ops.actor.branchId, name: 'Native Borrower' });
    const scheme = await insertTestScheme(t.db, grc.id);
    const loanDate = addDays(todayIST(), -45);
    const [l] = await t.db.insert(loans).values({
      customerId: c.id, concernId: grc.id, type: 'GOLD', subHead: 'GRC 7001', principalPaise: 5_000_000n, source: 'NATIVE', loanDate, ...scheme,
    }).returning();
    const disbursal = { seq: 1, kind: 'DISBURSAL' as const, eventDate: loanDate, principalPaise: 5_000_000n, interestPaise: 0n, payload: {} };
    await t.db.insert(loanEvents).values({ loanId: l!.id, ...disbursal });
    await insertLoan(t.db, { customerId: c.id, concernId: grc.id, type: 'GOLD', subHead: 'GRC 7002', principal: 100n, pendingPrincipal: 100n, pendingInterest: 7n });
    const expected = loanBalance({
      source: 'NATIVE', loanDate, openingAnchor: null, scheme: parseStoredSchemeConfig(TEST_SCHEME_CONFIG_V2), events: [disbursal],
    }, todayIST());
    if (expected.kind !== 'ACCRUED') throw new Error('the test scheme must accrue');
    expect(expected.balance.interestPaise).toBeGreaterThan(0n);

    const rows = await listCustomerLoans(t.db, ops.actor, c.id);
    const native = rows.find((r) => r.id === l!.id)!;
    expect(native).toMatchObject({ balanceUnreadable: false, balanceKind: 'ACCRUED', balancePending: null });
    expect(native.balance).toEqual(expected.balance);
    expect(rows.find((r) => r.subHead === 'GRC 7002')).toMatchObject({ balanceKind: 'IMPORTED', balancePending: 'SCHEME_NOT_ASSIGNED', balanceUnreadable: false });

    const o = await getCustomerOverview(t.db, ops.actor, c.id);
    expect(o.outstandingPaise).toBe(expected.balance.principalPaise + 100n);
    expect(o.interestDuePaise).toBe(expected.balance.interestPaise + expected.balance.penalPaise + 7n);
    const s = (await customerLoanSummaries(t.db, ops.actor, [c.id])).get(c.id)!;
    expect(s).toEqual({ loans: 2, openLoans: 2, outstandingPaise: expected.balance.totalPaise + 107n, unreadableLoans: 0 });
  });
  it('an unreadable loan is left out of the list total and counted, never added as ₹0', async () => {
    const grc = await seedConcernRow(t.db, 'GRC');
    const c = await insertCustomer(t.db, { branchId: ops.actor.branchId });
    await insertLoan(t.db, { customerId: c.id, concernId: grc.id, type: 'GOLD', subHead: 'GRC 7101', principal: 300n, pendingPrincipal: 300n, pendingInterest: 3n });
    const bad = await insertLoan(t.db, { customerId: c.id, concernId: grc.id, type: 'GOLD', subHead: 'GRC 7102', principal: 200n, pendingPrincipal: 200n, pendingInterest: 2n });
    await t.db.insert(loanEvents).values({ loanId: bad.id, seq: 2, kind: 'PAYMENT', eventDate: '2026-11-10', principalPaise: 0n, interestPaise: 0n });
    expect((await customerLoanSummaries(t.db, ops.actor, [c.id])).get(c.id)).toEqual({ loans: 2, openLoans: 2, outstandingPaise: 303n, unreadableLoans: 1 });
  });
});

describe('loanTypeSplit (F3)', () => {
  it('lists Gold / Unsecured / Bike / Car in order with zero rows, counts and totals', async () => {
    const split = loanTypeSplit(await listCustomerLoans(t.db, ops.actor, custId));
    expect(split).toEqual([
      { type: 'GOLD', count: 2, principalPaise: 15_000_000n, outstandingPaise: 13_000_000n, interestDuePaise: 120_149n },
      { type: 'UNSECURED', count: 1, principalPaise: 100_000n, outstandingPaise: 0n, interestDuePaise: 0n },
      { type: 'BIKE', count: 1, principalPaise: 6_000_000n, outstandingPaise: 2_500_000n, interestDuePaise: 0n },
      { type: 'CAR', count: 0, principalPaise: 0n, outstandingPaise: 0n, interestDuePaise: 0n },
    ]);
    expect(sumLoanTypeSplit(split)).toEqual({ count: 4, principalPaise: 21_100_000n, outstandingPaise: 15_500_000n, interestDuePaise: 120_149n });
  });
  it('is all zeros for no loans', () => {
    const split = loanTypeSplit([] as CustomerLoanRow[]);
    expect(split.map((s) => s.type)).toEqual(['GOLD', 'UNSECURED', 'BIKE', 'CAR']);
    expect(split.every((s) => s.count === 0 && s.principalPaise === 0n)).toBe(true);
  });
});

describe('getCustomerOverview', () => {
  it('sums opening balances, counts open loans and complaints, worst LTV is a Stage 2 placeholder', async () => {
    const o = await getCustomerOverview(t.db, ops.actor, custId);
    expect(o).toMatchObject({
      outstandingPaise: 15_500_000n, interestDuePaise: 120_149n, worstLtvBps: null, riskFlags: ['AADHAAR_UNVERIFIED'], openLoans: 3, openComplaints: 1,
    });
  });
  it('takes missing documents from the documents module (kyc depends on customers, so it is passed in), within scope', async () => {
    const seen: string[] = [];
    const o = await getCustomerOverview(t.db, ops.actor, emptyCustId, {
      missingDocuments: async (id) => { seen.push(id); return ['Aadhaar', 'Photo']; },
    });
    expect(o.missingDocuments).toEqual(['Aadhaar', 'Photo']);
    expect(seen).toEqual([emptyCustId]);
    expect((await getCustomerOverview(t.db, ops.actor, emptyCustId)).missingDocuments).toEqual([]);
  });
  it('is branch-scoped', async () => {
    await expect(getCustomerOverview(t.db, opsB2.actor, custId)).rejects.toThrow(NotFoundError);
  });
});

describe('getCustomer360Header', () => {
  it('finds by CID with masked Aadhaar, phones, flags and the loans\' follow-by / support staff', async () => {
    const h = await getCustomer360Header(t.db, ops.actor, 'cid0187');
    expect(h).toMatchObject({
      id: custId, cid: 'CID0187', legacySno: '12', fullName: 'Kumar', aadhaarMasked: 'XXXX XXXX 2346', riskFlags: ['AADHAAR_UNVERIFIED'],
      followBy: ['Dheepak'], support: ['Dheepak'], referralPartner: null, preferredLanguage: 'ta',
    });
    expect(h.phones.map((p) => [p.phone, p.isPrimary])).toEqual([['9876543210', true], ['9123456780', false]]);
    await expect(getCustomer360Header(t.db, opsB2.actor, 'CID0187')).rejects.toThrow(NotFoundError);
  });
});
