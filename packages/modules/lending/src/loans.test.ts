import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_SCHEME_CONFIG_V2, createTestDb, forceTestLoanColumns, insertTestGoldLot, insertTestScheme, type TestDb } from '@mmgc/db/testing';
import {
  auditLog, documentTemplateVersions, documents, eq, generatedDocuments, loans, staff, type Db,
} from '@mmgc/db';
import { listCustomerLoans } from '@mmgc/customers';
import { accrue, parseStoredSchemeConfig, todayIST, type LoanBalanceResult } from '@mmgc/domain';
import { ForbiddenError, NotFoundError } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern } from '@mmgc/platform/testing';
import { getLoanDetail, getLoanFile, getLoanPage, importedSheetOf, listLoans } from './index';
import { seedCustomer, seedImportedLoan, seedNativeLoan } from './journey-test-seed';

// I3 (integration): the loan page reads the one derivation (customers' deriveLoanBalances → domain loanBalance) with the
// real interest engine (track A). loanBalance is wrapped only to force an unexpected failure in one test.
const forced = vi.hoisted(() => ({ next: null as null | (() => never) }));
vi.mock('@mmgc/domain', async (orig) => {
  const real = await orig<typeof import('@mmgc/domain')>();
  return { ...real, loanBalance: (...a: Parameters<typeof real.loanBalance>): LoanBalanceResult => {
    if (forced.next) { const f = forced.next; forced.next = null; return { kind: 'UNREADABLE', problem: 'UNAVAILABLE', error: (() => { try { f(); } catch (e) { return e; } })() }; }
    return real.loanBalance(...a);
  } };
});
const LOAN_EVENTS = [{ seq: 1, kind: 'DISBURSAL' as const, eventDate: '2026-11-01', principalPaise: 9_000_000n, interestPaise: 0n, payload: {} }];
const engine = (asOf: string) => accrue(LOAN_EVENTS, parseStoredSchemeConfig(TEST_SCHEME_CONFIG_V2), asOf);

let t: TestDb;
let db: Db;
let md: Awaited<ReturnType<typeof makeStaff>>;
let ops: Awaited<ReturnType<typeof makeStaff>>;
let opsB2: Awaited<ReturnType<typeof makeStaff>>;
let ids: { native: string; imported: string; b2: string; closed: string; lot: string; jewels: string[]; doc: string; otherDoc: string };

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
  md = await makeStaff(db, { roles: ['MD'] });
  ops = await makeStaff(db, { roles: ['OPERATIONS'] });
  opsB2 = await makeStaff(db, { roles: ['OPERATIONS'] });
  const ho = await seedBranch(db, 'HO');
  const b2 = await seedBranch(db, 'B2');
  await db.update(staff).set({ branchId: b2.id }).where(eq(staff.id, opsB2.id));
  opsB2.actor = { ...opsB2.actor, branchId: b2.id };
  const grc = await seedConcern(db, 'GRC');
  const scheme = await insertTestScheme(db, grc.id);
  const kumar = await seedCustomer(db, ho.id, 'Kumaravel Ramasamy');
  const devi = await seedCustomer(db, ho.id, 'Devi Shanmugam');
  const far = await seedCustomer(db, b2.id, 'Bala Tiruppur');
  const n = await seedNativeLoan(db, { customerId: kumar.id, branchId: ho.id, concernId: grc.id, scheme, staffId: md.id, subHead: 'GRC 5970', loanDate: '2026-11-01' });
  const imp = await seedImportedLoan(db, { customerId: devi.id, concernId: grc.id, staffId: md.id, subHead: 'GRC 4100', loanDate: '2025-01-15' });
  const b2Loan = await seedImportedLoan(db, { customerId: far.id, concernId: grc.id, staffId: md.id, subHead: 'GRC 4200', loanDate: null });
  const closed = await seedImportedLoan(db, { customerId: devi.id, concernId: grc.id, staffId: md.id, subHead: 'GRC 3000', loanDate: '2024-03-01', status: 'CLOSED' });
  const [tpl] = await db.select().from(documentTemplateVersions).where(eq(documentTemplateVersions.kind, 'LOAN_AGREEMENT')).limit(1);
  const docRow = (customerId: string, loanId: string, key: string) => ({
    customerId, loanId, type: 'LOAN_AGREEMENT' as const, category: 'LOAN_AGREEMENT' as const, s3Key: key, sha256: 'a'.repeat(64),
    mime: 'application/pdf', sizeBytes: 100, uploadedBy: md.id,
  });
  const [doc] = await db.insert(documents).values(docRow(kumar.id, n.loanId, `vault/customers/${kumar.id}/generated/1.pdf`)).returning();
  const [other] = await db.insert(documents).values(docRow(devi.id, imp.loanId, `vault/customers/${devi.id}/generated/2.pdf`)).returning();
  await db.insert(generatedDocuments).values({ documentId: doc!.id, kind: 'LOAN_AGREEMENT', templateVersionId: tpl!.id, isDraft: true, dataSha256: 'b'.repeat(64) });
  ids = { native: n.loanId, imported: imp.loanId, b2: b2Loan.loanId, closed: closed.loanId, lot: n.lotId, jewels: n.jewelIds, doc: doc!.id, otherDoc: other!.id };
});
afterAll(async () => { await t.drop(); });
beforeEach(() => { forced.next = null; });

describe('listLoans', () => {
  it('needs loans.view', async () => {
    const it = await makeStaff(db, { roles: ['IT_ADMIN'] });
    await expect(listLoans(db, it.actor, {})).rejects.toThrow(ForbiddenError);
  });
  it('lists every branch for an all-branch role, newest loan date first, undated last', async () => {
    const r = await listLoans(db, md.actor, {});
    expect(r.total).toBe(4);
    expect(r.rows.map((x) => x.subHead)).toEqual(['GRC 5970', 'GRC 4100', 'GRC 3000', 'GRC 4200']);
    expect(r.rows[0]).toMatchObject({ customerName: 'Kumaravel Ramasamy', concernCode: 'GRC', type: 'GOLD', status: 'OPEN', source: 'NATIVE', principalPaise: 9_000_000n });
    expect(r).toMatchObject({ page: 1, pageSize: 50 });
  });
  it('a branch role sees only its branch', async () => {
    expect((await listLoans(db, ops.actor, {})).rows.map((x) => x.subHead).sort()).toEqual(['GRC 3000', 'GRC 4100', 'GRC 5970']);
    expect((await listLoans(db, opsB2.actor, {})).rows.map((x) => x.subHead)).toEqual(['GRC 4200']);
  });
  it('searches by CID, loan number or name; filters by status', async () => {
    const [first] = (await listLoans(db, md.actor, { q: 'GRC 59' })).rows;
    expect(first?.subHead).toBe('GRC 5970');
    const byCid = await listLoans(db, md.actor, { q: first!.customerCid.toLowerCase() });
    expect(byCid.rows.map((x) => x.subHead)).toEqual(['GRC 5970']);
    expect((await listLoans(db, md.actor, { q: 'devi' })).total).toBe(2);
    expect((await listLoans(db, md.actor, { q: 'devi', status: 'OPEN' })).rows.map((x) => x.subHead)).toEqual(['GRC 4100']);
    expect((await listLoans(db, md.actor, { q: '100%' })).total).toBe(0);
    expect((await listLoans(db, ops.actor, { q: 'Bala' })).total).toBe(0);
  });
  it('pages and sorts on the server', async () => {
    const p1 = await listLoans(db, md.actor, { pageSize: 2, sort: { id: 'subHead', desc: false } });
    const p2 = await listLoans(db, md.actor, { pageSize: 2, page: 2, sort: { id: 'subHead', desc: false } });
    expect([...p1.rows, ...p2.rows].map((x) => x.subHead)).toEqual(['GRC 3000', 'GRC 4100', 'GRC 4200', 'GRC 5970']);
    expect(p2).toMatchObject({ total: 4, page: 2, pageSize: 2 });
    expect((await listLoans(db, md.actor, { pageSize: 5000 })).pageSize).toBe(200);
  });
});

describe('getLoanDetail', () => {
  it('a native loan: scheme pin, gold lot, template, documents and the balance from the interest engine as of today', async () => {
    const d = await getLoanDetail(db, ops.actor, ids.native);
    expect(d.scheme).toMatchObject({ version: 1, config: expect.objectContaining({ schemaVersion: 2, rateBps: 300 }) });
    expect(d.goldLot).toMatchObject({ id: ids.lot, status: 'UNDER_LOAN', location: 'COUNTER', referenceNetMg: 20_000, frozen: false });
    expect(d.documents.map((x) => x.id)).toEqual([ids.doc]);
    const a = engine(todayIST());
    expect(d.balance).toEqual({ principalPaise: a.principalPaise, interestPaise: a.interestPaise, penalPaise: a.penalPaise, totalPaise: a.totalPaise, asOf: todayIST() });
    expect(a.interestPaise).toBeGreaterThan(0n);
  });
  it('I3: the loan page, getLoanDetail and the Customer 360 loan row show the same figures', async () => {
    const d = await getLoanDetail(db, ops.actor, ids.native);
    const p = await getLoanPage(db, ops.actor, ids.native);
    const row = (await listCustomerLoans(db, ops.actor, d.customerId)).find((r) => r.id === ids.native)!;
    expect(p.loan.balance).toEqual(d.balance);
    expect(row).toMatchObject({ balanceKind: 'ACCRUED', balanceUnreadable: false });
    expect({ ...row.balance }).toEqual({ ...d.balance!, monthsDue: null, lastPaidDate: null, lastPaidPaise: null });
  });
  it('an imported loan without a scheme has no accrued balance', async () => {
    const d = await getLoanDetail(db, md.actor, ids.imported);
    expect(d).toMatchObject({ source: 'IMPORT', scheme: null, goldLot: null, balance: null });
  });
  it('another branch’s loan, a missing loan and a non-uuid are all NotFound', async () => {
    await expect(getLoanDetail(db, opsB2.actor, ids.native)).rejects.toThrow(NotFoundError);
    await expect(getLoanDetail(db, md.actor, '00000000-0000-4000-8000-000000000000')).rejects.toThrow(NotFoundError);
    await expect(getLoanDetail(db, md.actor, 'GRC 5970')).rejects.toThrow(NotFoundError);
  });
});

describe('getLoanPage', () => {
  it('gathers the gold lot’s jewels, events, generated documents and the originating request', async () => {
    const p = await getLoanPage(db, ops.actor, ids.native, '2026-11-28');
    expect(p.accrual).toEqual(engine('2026-11-28'));
    expect(p.loan.balance?.totalPaise).toBe(engine('2026-11-28').totalPaise);
    expect(p.accrualProblem).toBeNull();
    expect(p.jewels.map((j) => [j.lineNo, j.description, j.netMg, j.photoCount, j.huid])).toEqual([[1, 'Chain', 12_000, 2, null], [2, 'Ring', 8_000, 0, 'AB12CD']]);
    expect(p.lotReferencePhotoCount).toBe(1);
    expect(p.events).toEqual([expect.objectContaining({ seq: 1, kind: 'DISBURSAL', eventDate: '2026-11-01' })]);
    expect(p.events[0]).not.toHaveProperty('payload');
    expect(p.generated).toEqual([expect.objectContaining({ documentId: ids.doc, kind: 'LOAN_AGREEMENT', isDraft: true })]);
    expect(p.request).toBeNull();
    expect(p.branchName).toBe('HO branch');
  });
  it('a balance that cannot be worked out does not fail the page', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    forced.next = () => { throw new Error('boom with CID0101 inside'); };
    const p = await getLoanPage(db, ops.actor, ids.native);
    expect(p).toMatchObject({ accrualProblem: 'UNAVAILABLE', accrualRef: expect.stringMatching(/^[0-9A-F]{8}$/) });
    expect(JSON.stringify(spy.mock.calls)).not.toContain('CID0101');
    spy.mockRestore();
  });
  it('an imported loan shows the opening balance from the sheet', async () => {
    const p = await getLoanPage(db, md.actor, ids.imported);
    expect(p.importedBalance).toEqual({ principalPaise: 5_000_000n, interestPaise: 120_000n, totalPaise: 5_120_000n, asOf: '2026-10-31' });
    expect(p).toMatchObject({ accrual: null, accrualProblem: 'SCHEME_NOT_ASSIGNED', roiBpsPerMonth: 200, jewels: [], lotReferencePhotoCount: 0 });
  });
  it('an imported loan shows what the import stored (sheet terms + opening figures); a native loan has none', async () => {
    const terms = { sheet: 'MASTER', row: 12, subHeadAsWritten: 'grc 4100', interestOrEmiPaise: '150050', closingPaise: null, dueNowPaise: '120000', ltv: '72%', remarks: 'paid by son' };
    await db.update(loans).set({ legacyTerms: terms }).where(eq(loans.id, ids.imported));
    const p = await getLoanPage(db, ops.actor, ids.imported);
    expect(p.importedSheet).toEqual({
      terms,
      opening: {
        principalPaise: 5_000_000n, interestPaise: 120_000n, penalPaise: 0n, totalPaise: 5_120_000n, asOf: '2026-10-31',
        monthsDue: 2, lastPaidDate: '2026-08-31', lastPaidPaise: 100_000n,
      },
    });
    expect((await getLoanPage(db, ops.actor, ids.native)).importedSheet).toBeNull();
    // Same permission and branch scope as the loan page.
    await expect(getLoanPage(db, opsB2.actor, ids.imported)).rejects.toThrow(NotFoundError);
  });
  it('importedSheetOf: unreadable terms or opening event give null parts, never a made-up figure', () => {
    const ev = { seq: 1, kind: 'OPENING_BALANCE' as const, eventDate: '2026-10-31', principalPaise: 10n, interestPaise: 1n, payload: { monthsDue: 'x' } };
    expect(importedSheetOf('IMPORT', ['not', 'an', 'object'], [ev])).toEqual({ terms: null, opening: null });
    expect(importedSheetOf('IMPORT', null, [])).toEqual({ terms: null, opening: null });
    expect(importedSheetOf('NATIVE', { sheet: 'MASTER' }, [ev])).toBeNull();
  });
  it('a scheme version with assumed rules (v1, never re-saved) is reported, not crashed on', async () => {
    const grc = await seedConcern(db, 'GRC');
    const v1 = {
      interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7, penalRateBps: 200,
      penalBasis: 'OVERDUE_INTEREST', rounding: 'PAISA', tenureMonths: 12, maxLtvBps: 7500, loanPerGramPaise: { '916': '500000' }, emiMethod: null,
    };
    const scheme = await insertTestScheme(db, grc.id, v1);
    const c = await seedCustomer(db, (await seedBranch(db, 'HO')).id, 'Old Scheme Customer');
    const { loanId } = await seedImportedLoan(db, { customerId: c.id, concernId: grc.id, staffId: md.id, subHead: 'GRC 1000' });
    // An (old) scheme on an imported loan — a row the 0024 guard now refuses (v2 only, with its anchor, by request); the
    // page must still read it safely.
    await forceTestLoanColumns(db, loanId, scheme);
    const p = await getLoanPage(db, md.actor, loanId);
    // I3: an imported loan keeps its sheet figures while its assigned scheme is not bookable.
    expect(p).toMatchObject({ accrual: null, accrualProblem: 'NOT_BOOKABLE', importedBalance: { totalPaise: 5_120_000n }, loan: { balance: null, scheme: { version: 1 } } });
    expect(p.schemeAssumed.length).toBeGreaterThan(0);
  });
});

describe('imported loans and unreadable schemes', () => {
  it('an imported loan with a bookable scheme has no balance until its opening anchor is chosen (assign-scheme screen)', async () => {
    const grc = await seedConcern(db, 'GRC');
    const scheme = await insertTestScheme(db, grc.id);
    const c = await seedCustomer(db, (await seedBranch(db, 'HO')).id, 'Anchor Customer');
    const { loanId } = await seedImportedLoan(db, { customerId: c.id, concernId: grc.id, staffId: md.id, subHead: 'GRC 1100' });
    // A scheme without its anchor (a row the 0024 guard refuses; the assign screen sets both) has no balance.
    await forceTestLoanColumns(db, loanId, scheme);
    expect((await getLoanDetail(db, md.actor, loanId)).balance).toBeNull();
    const p = await getLoanPage(db, md.actor, loanId);
    expect(p).toMatchObject({ accrual: null, accrualProblem: 'IMPORT_ANCHOR', importedBalance: { totalPaise: 5_120_000n } });
    // Once the MD chooses the anchor (0018 loans.opening_anchor), interest after the import is worked out.
    await forceTestLoanColumns(db, loanId, { openingAnchor: 'AS_OF_DATE' });
    const after = await getLoanPage(db, md.actor, loanId, '2026-11-30');
    expect(after).toMatchObject({ accrualProblem: null, importedBalance: null, accrual: { asOf: '2026-11-30' } });
    expect(after.accrual!.totalPaise).toBeGreaterThan(5_120_000n);
    expect((await getLoanDetail(db, md.actor, loanId)).balance).not.toBeNull();
  });
  it('a stored config that cannot be read at all does not crash the page', async () => {
    const grc = await seedConcern(db, 'GRC');
    const scheme = await insertTestScheme(db, grc.id, { schemaVersion: 7 });
    const c = await seedCustomer(db, (await seedBranch(db, 'HO')).id, 'Broken Scheme Customer');
    const { loanId } = await seedImportedLoan(db, { customerId: c.id, concernId: grc.id, staffId: md.id, subHead: 'GRC 1200' });
    await forceTestLoanColumns(db, loanId, scheme);
    expect(await getLoanPage(db, md.actor, loanId)).toMatchObject({ accrual: null, accrualProblem: 'NOT_BOOKABLE', loan: { scheme: null } });
  });
});

describe('getLoanFile (photos)', () => {
  it('I-2: jewel and lot photos are served without a per-view audit row (they are not ID images)', async () => {
    const before = await db.select({ seq: auditLog.seq }).from(auditLog);
    await getLoanFile(db, ops.actor, ids.native, { kind: 'jewelPhoto', jewelId: ids.jewels[0]!, index: 1 });
    await getLoanFile(db, ops.actor, ids.native, { kind: 'lotPhoto', index: 1 });
    expect(await db.select({ seq: auditLog.seq }).from(auditLog)).toHaveLength(before.length);
  });
  it('I-2: the loan PDFs are not served here (one way: the documents route, getDocumentFile)', async () => {
    await expect(getLoanFile(db, ops.actor, ids.native, { kind: 'document', documentId: ids.doc } as never)).rejects.toThrow(NotFoundError);
  });
  it('serves the photos of jewels in the loan’s gold lot and the lot reference photos (1-based)', async () => {
    expect(await getLoanFile(db, ops.actor, ids.native, { kind: 'jewelPhoto', jewelId: ids.jewels[0]!, index: 2 })).toMatchObject({ mime: 'image/png', fileName: 'GRC_5970-jewel-1-2.png' });
    await expect(getLoanFile(db, ops.actor, ids.native, { kind: 'jewelPhoto', jewelId: ids.jewels[0]!, index: 3 })).rejects.toThrow(NotFoundError);
    await expect(getLoanFile(db, ops.actor, ids.native, { kind: 'jewelPhoto', jewelId: ids.jewels[1]!, index: 1 })).rejects.toThrow(NotFoundError);
    await expect(getLoanFile(db, ops.actor, ids.native, { kind: 'jewelPhoto', jewelId: 'not-a-uuid', index: 1 })).rejects.toThrow(NotFoundError);
    await expect(getLoanFile(db, ops.actor, ids.native, { kind: 'lotPhoto', index: 0 })).rejects.toThrow(NotFoundError);
    expect(await getLoanFile(db, ops.actor, ids.native, { kind: 'lotPhoto', index: 1 })).toMatchObject({ mime: 'image/webp', s3Key: 'vault/gold-lots/l/reference/1.webp' });
    await expect(getLoanFile(db, ops.actor, ids.imported, { kind: 'lotPhoto', index: 1 })).rejects.toThrow(NotFoundError);
    // A jewel of another loan's lot is never served through this loan.
    await expect(getLoanFile(db, ops.actor, ids.imported, { kind: 'jewelPhoto', jewelId: ids.jewels[0]!, index: 1 })).rejects.toThrow(NotFoundError);
  });
  it('is branch-scoped through the loan and needs loans.view', async () => {
    await expect(getLoanFile(db, opsB2.actor, ids.native, { kind: 'lotPhoto', index: 1 })).rejects.toThrow(NotFoundError);
    await expect(getLoanFile(db, md.actor, '00000000-0000-4000-8000-000000000000', { kind: 'lotPhoto', index: 1 })).rejects.toThrow(NotFoundError);
    const it = await makeStaff(db, { roles: ['IT_ADMIN'] });
    await expect(getLoanFile(db, it.actor, ids.native, { kind: 'lotPhoto', index: 1 })).rejects.toThrow(ForbiddenError);
  });
  it('I-2: a loan whose scheme config cannot be read still serves its photos (the scope check reads no scheme)', async () => {
    const grc = await seedConcern(db, 'GRC');
    const broken = await insertTestScheme(db, grc.id, { schemaVersion: 7 });
    const ho = await seedBranch(db, 'HO');
    const c = await seedCustomer(db, ho.id, 'Broken Scheme Photos');
    const { loanId } = await seedImportedLoan(db, { customerId: c.id, concernId: grc.id, staffId: md.id, subHead: 'GRC 1300' });
    // Stage 4: the loan points at its lot in the transaction of the lot's first custody event.
    await insertTestGoldLot(db, {
      lotNo: 'LOT777001', ownerKind: 'LOAN', customerId: c.id, branchId: ho.id, referenceGrossMg: 1_000, referenceNetMg: 900,
      referencePhotoKeys: ['vault/gold-lots/b/reference/1.jpg'],
    }, { holderStaffId: md.id, alsoInTx: (tx, lot) => tx.update(loans).set({ goldLotId: lot.id }).where(eq(loans.id, loanId)) });
    // An unreadable scheme on an imported loan: a row the 0024 guard now refuses; the photos must still be served.
    await forceTestLoanColumns(db, loanId, broken);
    await expect(getLoanDetail(db, md.actor, loanId)).rejects.toThrow();
    expect(await getLoanFile(db, ops.actor, loanId, { kind: 'lotPhoto', index: 1 })).toEqual({
      s3Key: 'vault/gold-lots/b/reference/1.jpg', mime: 'image/jpeg', fileName: 'GRC_1300-LOT777001-1.jpg',
    });
  });
});
