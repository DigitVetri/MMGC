import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeAiProvider, type AiProvider, type ExplainIssuesInput, type SuggestColumnMappingInput } from '@mmgc/ai';
import { nextCid, storeKycSecret, vaultAad } from '@mmgc/customers';
import {
  actionItems, aiCalls, and, auditLog, inArray, customerEvents, customerPhones, customers, eq, importBatches, importIssues, importRows, kycSecrets, ledgerAccounts, ledgerEntries, ledgerTransactions, loanEvents, loans, sql,
  staffAliases, type Db,
} from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { openingBalanceOf, type LoanEventLike } from '@mmgc/domain';
import { postPendingOpeningBalances } from '@mmgc/ledger';
import { ConflictError, ForbiddenError, StaleEditError, ValidationError, decryptSecret, lookupHash, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import type { MappingOptions } from './checks';
import {
  acceptImport, commitImport, confirmImportMapping, createImportBatch, detectSheets, dryRunImport, explainImportIssues, exportImportReportXlsx,
  getImportReport, getIssueFacets, getMappingSamples, listImportBatches, openImportFile, listImportIssues, listSubtotalChecks, queryImportIssues, resolveImportIssue,
  resolveImportIssueGroup, runImportChecks, saveImportMapping, suggestImportMapping,
} from './imports';
import { readWorkbook } from './reader';
import { fakeS3 } from './testing/fake-s3';
import { buildXlsx, fakeAadhaar } from './testing/sheets';
import { cleanCustomers, expectedPaise, masterRows, type FakeCustomer } from './testing/synthetic';
import { importCellAad, type ColumnMapping } from './types';

let t: TestDb;
let db: Db;
let md: TestStaff;
let md2: TestStaff;
let it_: TestStaff;
let ops: TestStaff;
let dheepak: TestStaff;
const s3 = fakeS3();
const OPTIONS: MappingOptions = { asOfDate: '2026-11-27', defaultBranchCode: 'HO', defaultConcernCode: null, defaultLoanType: null };

beforeAll(async () => {
  process.env.S3_BUCKET_FILES = 'mmgc-files-test';
  t = await createTestDb();
  db = t.db;
  await seedBranch(db, 'HO');
  for (const c of ['AP', 'GRC', 'MAX']) await seedConcern(db, c);
  md = await makeStaff(db, { roles: ['MD'] });
  md2 = await makeStaff(db, { roles: ['MD'] });
  it_ = await makeStaff(db, { roles: ['IT_ADMIN'] });
  ops = await makeStaff(db, { roles: ['OPERATIONS'] });
  dheepak = await makeStaff(db, { roles: ['COLLECTION'], name: 'DHEEPAK' });
});
afterAll(async () => { await t.drop(); });

let fileSeq = 0;
/** Distinct bytes per call (a file can be imported once per database). */
async function sheetFile(customers: FakeCustomer[], extraSheets: Parameters<typeof buildXlsx>[0] = []) {
  fileSeq++;
  return buildXlsx([{ name: 'MASTER', rows: masterRows(customers) }, ...extraSheets, { name: `meta${fileSeq}`, rows: [['n'], [fileSeq]], state: 'hidden' }]);
}

async function upload(bytes: Uint8Array, actor = it_) {
  return createImportBatch(db, s3, actor.actor, { bytes, name: 'MASTER DATA.xlsx', mime: 'application/octet-stream' });
}

async function mapAll(batchId: string, actor = it_, options: Partial<MappingOptions> = {}, edit?: (m: ColumnMapping) => void) {
  const suggestions = await suggestImportMapping(db, s3, null, actor.actor, batchId);
  const columns: ColumnMapping = {};
  for (const s of suggestions) if (s.sheet === 'MASTER') (columns[s.sheet] ??= {})[s.header] = s.field;
  edit?.(columns);
  const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
  await confirmImportMapping(db, actor.actor, { batchId, columns, expectedVersion: b!.version, options: { ...OPTIONS, ...options } });
}

const version = async (id: string) => (await db.select({ v: importBatches.version }).from(importBatches).where(eq(importBatches.id, id)))[0]!.v;

describe('permissions', () => {
  it('upload/map/check need import.run (MD, IT); accept and commit need import.commit (MD)', async () => {
    const bytes = await sheetFile(cleanCustomers(1, { firstCid: 900 }));
    await expect(upload(bytes, ops)).rejects.toThrow(ForbiddenError);
    const { batchId } = await upload(bytes, it_);
    await mapAll(batchId, it_);
    await runImportChecks(db, s3, it_.actor, batchId);
    await expect(acceptImport(db, it_.actor, batchId, await version(batchId))).rejects.toThrow(ForbiddenError);
    await expect(commitImport(db, it_.actor, batchId)).rejects.toThrow(ForbiddenError);
    await expect(getImportReport(db, ops.actor, batchId)).rejects.toThrow(ForbiddenError);
  });
});

describe('upload', () => {
  it('stores the file under imports/, detects sheets, and returns the same batch for the same file', async () => {
    const bytes = await sheetFile(cleanCustomers(2, { firstCid: 800 }));
    const first = await upload(bytes);
    expect(first.existing).toBe(false);
    // Sealed in the app before it is stored: the object is not the file, and only this batch's AAD opens it.
    const stored = s3.objects.get(`mmgc-files-test/imports/${first.batchId}.xlsx`)!;
    expect(Buffer.from(stored).equals(Buffer.from(bytes))).toBe(false);
    expect(Buffer.from(stored).includes(Buffer.from('xl/worksheets'))).toBe(false);
    expect(openImportFile(stored, first.batchId)).toEqual(bytes);
    expect(() => openImportFile(stored, randomUUID())).toThrow();
    // Masked samples were stored at upload: the mapping screen does not read the file again.
    const saved = s3.objects.get(`mmgc-files-test/imports/${first.batchId}.xlsx`)!;
    s3.objects.delete(`mmgc-files-test/imports/${first.batchId}.xlsx`);
    const samples = await getMappingSamples(db, s3, it_.actor, first.batchId);
    expect(samples.MASTER!['Full name']).toEqual(['T. C. XXX', 'T.', 'T. C. XXX']);
    expect(JSON.stringify(samples)).not.toMatch(/Test Customer|98000/);
    s3.objects.set(`mmgc-files-test/imports/${first.batchId}.xlsx`, saved);
    expect(await upload(bytes)).toEqual({ batchId: first.batchId, existing: true });
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, first.batchId));
    expect(b!.status).toBe('DRAFT');
    expect(detectSheets(bytes, 'x').map((s) => s.sheet)).toContain('MASTER');
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.entityId, first.batchId));
    expect(audit!.action).toBe('import.uploaded');
  });
  it('rejects old .xls, empty, too large and unreadable files in plain English', async () => {
    await expect(upload(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2]))).rejects.toThrow(/\.xls/);
    await expect(upload(new Uint8Array())).rejects.toThrow(/empty/);
    await expect(upload(new Uint8Array(20 * 1024 * 1024 + 1).fill(65))).rejects.toThrow(/20 MB/);
    const broken = (await sheetFile(cleanCustomers(1))).slice(0, 300);
    await expect(upload(broken)).rejects.toThrow(ValidationError);
    await expect(upload(new TextEncoder().encode('just one line'))).rejects.toThrow(/header row/);
  });
});

describe('mapping', () => {
  it('rules first; AI only for the rest, with masked samples; AI failure falls back to manual', async () => {
    const custs = cleanCustomers(2, { firstCid: 700 });
    const rows = masterRows(custs);
    rows[0]!.push('Bal Amt Xq', 'Ref 98765432');
    rows[1]!.push('Kumaravel Raman 9876543210', 'x');
    const bytes = await buildXlsx([{ name: 'MASTER', rows }]);
    const { batchId } = await upload(bytes);
    const seen: SuggestColumnMappingInput[] = [];
    const fake = new FakeAiProvider({ db, mappings: { 'Bal Amt Xq': 'remarks' } });
    const spy: AiProvider = { ...fake, name: 'spy', suggestScheme: fake.suggestScheme.bind(fake), extractDocument: fake.extractDocument.bind(fake), explainIssues: fake.explainIssues.bind(fake), compareJewelPhotos: fake.compareJewelPhotos.bind(fake), structureNote: fake.structureNote.bind(fake), writeBrief: fake.writeBrief.bind(fake), routeQuestion: fake.routeQuestion.bind(fake),
      suggestColumnMapping: (input, ctx) => { seen.push(input); return fake.suggestColumnMapping(input, ctx); } };
    const s = await suggestImportMapping(db, s3, spy, it_.actor, batchId);
    expect(s.find((x) => x.header === 'CID')).toMatchObject({ field: 'cid', source: 'RULE' });
    expect(s.find((x) => x.header === 'Bal Amt Xq')).toMatchObject({ field: 'remarks', source: 'AI' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers).toEqual(['Bal Amt Xq', 'Ref XXXXXXXX']);
    expect(JSON.stringify(seen[0]!.maskedSamples)).not.toMatch(/9876543210|Kumaravel/);
    expect(seen[0]!.maskedSamples['Bal Amt Xq']![0]).toMatch(/^K\. R\. X+$/);
    const [call] = await db.select().from(aiCalls).where(eq(aiCalls.entityId, batchId));
    expect(call).toMatchObject({ purpose: 'COLUMN_MAPPING', outcome: 'OK' });
    const failing = await suggestImportMapping(db, s3, new FakeAiProvider({ fail: true }), it_.actor, batchId);
    expect(failing.find((x) => x.header === 'Bal Amt Xq')).toMatchObject({ field: null, source: 'NONE', reason: expect.stringMatching(/by hand/) });
  });

  it('a person confirms every column; one field per sheet; versions; saved template is offered next time', async () => {
    const bytes = await sheetFile(cleanCustomers(1, { firstCid: 600 }));
    const { batchId } = await upload(bytes);
    const v = await version(batchId);
    await expect(confirmImportMapping(db, it_.actor, { batchId, expectedVersion: v, columns: { MASTER: { CID: 'cid' } }, options: OPTIONS }))
      .rejects.toThrow(/every column/);
    const s = await suggestImportMapping(db, s3, null, it_.actor, batchId);
    const columns: ColumnMapping = { MASTER: Object.fromEntries(s.filter((x) => x.sheet === 'MASTER').map((x) => [x.header, x.field])) };
    await expect(confirmImportMapping(db, it_.actor, { batchId, expectedVersion: v, columns: { MASTER: { ...columns.MASTER, 'Nick name': 'cid' } }, options: OPTIONS }))
      .rejects.toThrow(/both mapped/);
    await expect(confirmImportMapping(db, it_.actor, { batchId, expectedVersion: v + 5, columns, options: OPTIONS })).rejects.toThrow(StaleEditError);
    await expect(confirmImportMapping(db, it_.actor, { batchId, expectedVersion: v, columns, options: { ...OPTIONS, defaultBranchCode: 'NOPE' } })).rejects.toThrow(/branch/);
    // Minor 8: no branch column is mapped, so the branch for these customers must be chosen (never the importer's own).
    expect(Object.values(columns.MASTER!)).not.toContain('branch');
    const noBranch = await confirmImportMapping(db, it_.actor, { batchId, expectedVersion: v, columns, options: { ...OPTIONS, defaultBranchCode: null } }).catch((e: unknown) => e);
    expect(noBranch).toBeInstanceOf(ValidationError);
    expect((noBranch as ValidationError).fieldErrors).toEqual({ defaultBranchCode: expect.stringMatching(/Choose the branch/) });
    await confirmImportMapping(db, it_.actor, { batchId, expectedVersion: v, columns, templateName: 'MMGC master', options: OPTIONS });
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    expect(b!.status).toBe('MAPPED');
    // A second file with the same layout gets the template.
    const other = await upload(await sheetFile(cleanCustomers(1, { firstCid: 601 })));
    const again = await suggestImportMapping(db, s3, null, it_.actor, other.batchId);
    expect(again.filter((x) => x.sheet === 'MASTER').every((x) => x.source === 'TEMPLATE')).toBe(true);
    // The contract form (no options) keeps the batch's earlier choices.
    await saveImportMapping(db, it_.actor, batchId, columns, b!.version);
    const [b2] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    expect((b2!.mapping as { options: MappingOptions }).options.asOfDate).toBe('2026-11-27');
  });
});

describe('clean sheet end to end', () => {
  const custs = cleanCustomers(5, { firstCid: 187 });
  let batchId: string;
  it('checks: report counts, totals by type, subtotals to the paisa; nothing sensitive in plain text', async () => {
    batchId = (await upload(await sheetFile(custs))).batchId;
    await mapAll(batchId);
    const report = await runImportChecks(db, s3, it_.actor, batchId);
    expect(report.batch.status).toBe('CHECKED');
    expect(report.unresolvedBlockers).toBe(0);
    expect(report.issueCounts.BLOCKER + report.issueCounts.WARNING).toBe(0);
    expect(report.totals!.loans).toBe(custs.reduce((a, c) => a + c.loans.length, 0));
    for (const c of custs) expect(report.totals!.perCustomerPaise[c.cid]).toBe(expectedPaise(c));
    const checks = await listSubtotalChecks(db, it_.actor, batchId);
    expect(checks.mismatches).toBe(0);
    expect(checks.total).toBe(10);
    const dump = JSON.stringify(await db.select().from(importRows).where(eq(importRows.batchId, batchId)))
      + JSON.stringify(await db.select().from(importIssues).where(eq(importIssues.batchId, batchId)));
    for (const c of custs) expect(dump).not.toContain(c.aadhaar!);
    const [row] = await db.select().from(importRows).where(eq(importRows.batchId, batchId)).limit(1);
    expect((row!.raw as Record<string, string>).Aadhaar).toMatch(/^v2\./);
  });

  it('dry run counts everything and saves nothing', async () => {
    const before = await db.select({ n: sql<number>`count(*)` }).from(customers);
    const r = await dryRunImport(db, it_.actor, batchId);
    expect(r).toMatchObject({ customersCreated: 5, mismatches: [] });
    expect(await db.select({ n: sql<number>`count(*)` }).from(customers)).toEqual(before);
  });

  it('commit (MD): customers keep CID, phones, vault, loans, opening balances, events, audit; post-commit check is clean', async () => {
    await expect(commitImport(db, md.actor, batchId)).rejects.toThrow(/accept/);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    const r = await commitImport(db, md.actor, batchId);
    expect(r).toEqual({ customersCreated: 5, loansCreated: custs.reduce((a, c) => a + c.loans.length, 0), aliasesCreated: 0, mismatches: [] });
    const rows = await db.select().from(customers).where(eq(customers.importBatchId, batchId));
    expect(rows.map((c) => c.cid).sort()).toEqual(custs.map((c) => c.cid).sort());
    const c0 = rows.find((c) => c.cid === 'CID0187')!;
    expect(c0).toMatchObject({ fullName: 'Test Customer 187', source: 'IMPORT', aadhaarLast4: fakeAadhaar(187).slice(-4) });
    // Same rule as registration (T2): no verified Aadhaar QR backs an imported record, so it is flagged unverified.
    expect(c0).toMatchObject({ aadhaarQrStatus: 'NOT_SCANNED', riskFlags: ['IMPORTED_UNCHECKED', 'AADHAAR_UNVERIFIED'] });
    const [phone] = await db.select().from(customerPhones).where(eq(customerPhones.customerId, c0.id));
    expect(phone).toMatchObject({ isPrimary: true, phoneHash: lookupHash('PHONE', phone!.phone) });
    const [secret] = await db.select().from(kycSecrets).where(eq(kycSecrets.customerId, c0.id));
    expect(decryptSecret(secret!.ciphertext, vaultAad(c0.id, 'AADHAAR'))).toBe(fakeAadhaar(187));
    for (const c of custs) {
      const id = rows.find((x) => x.cid === c.cid)!.id;
      const ls = await db.select().from(loans).where(eq(loans.customerId, id));
      expect(ls.map((l) => l.subHead).sort()).toEqual(c.loans.map((l) => String(l.subHead)).sort());
      let total = 0n;
      for (const l of ls) {
        expect(l).toMatchObject({ source: 'IMPORT', status: 'OPEN', followByStaffId: dheepak.id });
        const ev = await db.select().from(loanEvents).where(eq(loanEvents.loanId, l.id));
        total += openingBalanceOf(ev as LoanEventLike[]).totalPaise;
        expect(ev[0]).toMatchObject({ kind: 'OPENING_BALANCE', eventDate: '2026-11-27' });
      }
      expect(total).toBe(expectedPaise(c));
    }
    const [ev] = await db.select().from(customerEvents).where(eq(customerEvents.customerId, c0.id));
    expect(ev!.kind).toBe('IMPORTED');
    const audits = await db.select().from(auditLog).where(eq(auditLog.entityId, batchId));
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['import.uploaded', 'import.mapped', 'import.checked', 'import.accepted', 'import.committed']));
    expect(JSON.stringify(audits, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(fakeAadhaar(187));
    // Counter continues after the highest imported CID.
    expect(await nextCid(db)).toBe('CID0192');
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    expect(b!.status).toBe('COMMITTED');
    expect((b!.committedTotals as { mismatches: unknown[] }).mismatches).toEqual([]);
  });

  it('3a imports ↔ ledger: the MD posts the opening balances once; the ledger equals the import’s committed totals to the paisa', async () => {
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    const totals = (b!.totals as { totals: { byType: Record<string, { pendingPrincipalPaise: string; pendingInterestPaise: string }> } }).totals;
    const committed = b!.committedTotals as { perCustomerPaise: Record<string, string> };
    const sheetPrincipal = Object.values(totals.byType).reduce((a, x) => a + BigInt(x.pendingPrincipalPaise), 0n);
    const sheetInterest = Object.values(totals.byType).reduce((a, x) => a + BigInt(x.pendingInterestPaise), 0n);
    expect(Object.values(committed.perCustomerPaise).reduce((a, x) => a + BigInt(x), 0n)).toBe(sheetPrincipal + sheetInterest);
    const r = await postPendingOpeningBalances(db, md.actor);
    expect(r.failed).toBe(0);
    expect(r.posted).toBeGreaterThan(0);
    const batchLoans = db.select({ id: loans.id }).from(loans).where(eq(loans.importBatchId, batchId));
    const sums = await db.select({ kind: ledgerAccounts.kind, side: ledgerEntries.side, total: sql<string>`sum(${ledgerEntries.amountPaise})::text` })
      .from(ledgerEntries).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerEntries.accountId))
      .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
      .where(and(eq(ledgerTransactions.kind, 'OPENING_BALANCE'), inArray(ledgerTransactions.loanId, batchLoans)))
      .groupBy(ledgerAccounts.kind, ledgerEntries.side);
    const of = (kind: string, side: string) => BigInt(sums.find((x) => x.kind === kind && x.side === side)?.total ?? '0');
    expect(of('LOAN_PRINCIPAL', 'DR')).toBe(sheetPrincipal);
    expect(of('INTEREST_RECEIVABLE', 'DR')).toBe(sheetInterest);
    // Idempotent: a second run posts nothing more.
    expect(await postPendingOpeningBalances(db, md.actor)).toMatchObject({ posted: 0, failed: 0 });
  });

  it('a committed file cannot be committed again, and re-uploading it returns the committed batch', async () => {
    await expect(commitImport(db, md.actor, batchId)).rejects.toThrow(ConflictError);
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    expect(b!.status).toBe('COMMITTED');
    expect((await listImportBatches(db, it_.actor)).find((x) => x.id === batchId)!.status).toBe('COMMITTED');
  });
});

describe('issues gate the commit; decisions are honoured', () => {
  it('blockers stop accept until decided; exclude / accept / alias; decisions survive a re-run of the checks', async () => {
    const custs: FakeCustomer[] = [
      { cid: 'CID0301', name: 'Gate One', loans: [{ subHead: 'GRC 3011', pendingPrincipal: 100, pendingInt: 1 }, { subHead: 'GRC 3012', principal: 100, pendingPrincipal: 'abc' }], subtotal: false },
      { cid: 'CID0302', name: 'Gate Two', loans: [{ subHead: 'GRC 3021', pendingPrincipal: 50, pendingInt: 5 }], subtotal: { pendingPrincipal: 50, pendingInt: 6 } },
      { cid: 'CID0303', name: 'Gate Three', loans: [{ subHead: 'GRC 3031', pendingPrincipal: 10, followBy: 'DEEPAK' }], subtotal: false },
    ];
    const { batchId } = await upload(await sheetFile(custs));
    await mapAll(batchId);
    let report = await runImportChecks(db, s3, it_.actor, batchId);
    expect(report.unresolvedBlockers).toBe(2);
    await expect(acceptImport(db, md.actor, batchId, await version(batchId))).rejects.toThrow(/2 blocking issues/);
    const issues = (await listImportIssues(db, it_.actor, batchId)).rows;
    const bad = issues.find((i) => i.code === 'BAD_AMOUNT')!;
    const mismatch = issues.find((i) => i.code === 'SUBTOTAL_MISMATCH')!;
    const staffIssue = issues.find((i) => i.code === 'UNKNOWN_STAFF')!;
    await expect(resolveImportIssue(db, it_.actor, bad.id, { action: 'ACCEPT', reason: 'looks fine' })).rejects.toThrow(/cannot just be accepted/);
    await expect(resolveImportIssue(db, it_.actor, bad.id, { action: 'EXCLUDE', reason: '' })).rejects.toThrow(ValidationError);
    await resolveImportIssue(db, it_.actor, bad.id, { action: 'EXCLUDE', reason: 'loan closed, will be entered by hand' });
    await resolveImportIssue(db, it_.actor, mismatch.id, { action: 'ACCEPT', reason: 'subtotal row had a typing mistake' });
    await resolveImportIssue(db, it_.actor, staffIssue.id, { action: 'MAP_ALIAS', staffId: dheepak.id });
    expect((await queryImportIssues(db, it_.actor, batchId, { status: 'open', severity: 'BLOCKER' })).total).toBe(0);
    const facets = await getIssueFacets(db, it_.actor, batchId);
    expect(facets.codes.find((c) => c.code === 'BAD_AMOUNT')).toMatchObject({ total: 1, open: 0 });
    // Re-running the checks keeps the decisions.
    report = await runImportChecks(db, s3, it_.actor, batchId);
    expect(report.unresolvedBlockers).toBe(0);
    const n = await resolveImportIssueGroup(db, it_.actor, { batchId, code: 'UNMAPPED_COLUMN', action: 'ACCEPT', reason: 'not needed' });
    expect(n).toBeGreaterThanOrEqual(0);
    await acceptImport(db, md2.actor, batchId, await version(batchId));
    const badNow = (await queryImportIssues(db, it_.actor, batchId, { code: 'BAD_AMOUNT' })).rows[0]!;
    expect(badNow.resolution).toMatchObject({ action: 'EXCLUDE' });
    await expect(resolveImportIssue(db, it_.actor, badNow.id, { action: 'REOPEN' })).rejects.toThrow(ConflictError);
    const r = await commitImport(db, md.actor, batchId);
    expect(r.customersCreated).toBe(3);
    expect(r.loansCreated).toBe(3);
    expect(r.aliasesCreated).toBe(1);
    // CID0301 had no subtotal row, so its sheet total is its readable loan rows (the left-out row had no amount);
    // CID0302's subtotal difference was accepted, so it is announced after the commit.
    expect(r.mismatches).toEqual([{ cid: 'CID0302', sheetPaise: 5600n, dbPaise: 5500n }]);
    // The difference is raised to the MDs in My actions.
    const [item] = await db.select().from(actionItems).where(eq(actionItems.entityId, batchId));
    expect(item).toMatchObject({ kind: 'import.postCommitDifferences', assigneeRole: 'MD', href: `/admin/import/${batchId}` });
    const [a] = await db.select().from(staffAliases).where(eq(staffAliases.aliasNormalised, 'deepak'));
    expect(a!.staffId).toBe(dheepak.id);
    const [loan] = await db.select().from(loans).where(eq(loans.subHead, 'GRC 3031'));
    expect(loan!.followByStaffId).toBe(dheepak.id);
    expect((await db.select().from(loans).where(eq(loans.subHead, 'GRC 3012')))).toEqual([]);
  });

  it('AI explanations of issue groups are suggestions only and see no personal data', async () => {
    const custs: FakeCustomer[] = [{ cid: 'CID0401', name: 'Explain Me', contact: '9123456789', loans: [{ subHead: 'GRC 4011', pendingPrincipal: 'x', contact: '12345' }], subtotal: false }];
    const { batchId } = await upload(await sheetFile(custs));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    const seen: ExplainIssuesInput[] = [];
    const fake = new FakeAiProvider({ db });
    const spy: AiProvider = { ...fake, name: 'spy', suggestScheme: fake.suggestScheme.bind(fake), extractDocument: fake.extractDocument.bind(fake), suggestColumnMapping: fake.suggestColumnMapping.bind(fake), compareJewelPhotos: fake.compareJewelPhotos.bind(fake), structureNote: fake.structureNote.bind(fake), writeBrief: fake.writeBrief.bind(fake), routeQuestion: fake.routeQuestion.bind(fake),
      explainIssues: (input, ctx) => { seen.push(input); return fake.explainIssues(input, ctx); } };
    const ex = await explainImportIssues(db, spy, it_.actor, batchId);
    expect(ex.map((e) => e.code)).toContain('BAD_AMOUNT');
    expect(JSON.stringify(seen)).not.toMatch(/Explain Me|9123456789/);
    const report = await getImportReport(db, it_.actor, batchId);
    expect(report.explanations).toEqual(ex);
    expect(report.unresolvedBlockers).toBeGreaterThan(0);
    const xlsx = await exportImportReportXlsx(db, it_.actor, batchId);
    const sheets: Record<string, string[][]> = {};
    readWorkbook(xlsx, 'xlsx', (name) => { sheets[name] = []; return { row: (_r, cells) => { sheets[name]!.push(cells.map((c) => c?.text ?? '')); } }; });
    expect(Object.keys(sheets)).toEqual(['Summary', 'Issues', 'Subtotal check']);
    expect(sheets.Issues!.length - 1).toBe((await listImportIssues(db, it_.actor, batchId)).total);
    expect(sheets.Issues!.some((r) => r[1] === 'BAD_AMOUNT' && r[2] === 'MASTER')).toBe(true);
  });

  it('a CID registered after the checks makes the commit fail cleanly (nothing saved, batch FAILED)', async () => {
    const custs = cleanCustomers(1, { firstCid: 501 });
    const { batchId } = await upload(await sheetFile(custs));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    const ho = await seedBranch(db, 'HO');
    await db.insert(customers).values({ cid: 'CID0501', branchId: ho.id, fullName: 'Walk In', nameNormalised: 'walk in' });
    await expect(commitImport(db, md.actor, batchId)).rejects.toThrow(/registered after the checks/);
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    expect(b).toMatchObject({ status: 'FAILED', failure: expect.stringMatching(/Run the checks again/) });
    expect(await db.select().from(loans).where(eq(loans.importBatchId, batchId))).toEqual([]);
    const report = await runImportChecks(db, s3, it_.actor, batchId);
    expect((await queryImportIssues(db, it_.actor, batchId, { code: 'CUSTOMER_ALREADY_EXISTS' })).total).toBe(1);
    expect(report.batch.status).toBe('CHECKED');
  });
});

describe('identity numbers registered meanwhile (I2: never a silent second record)', () => {
  it('an Aadhaar registered after the checks fails the commit; the re-run checks need a decision; "different person" imports it flagged', async () => {
    const aadhaar = fakeAadhaar(61);
    const custs: FakeCustomer[] = [{ cid: 'CID0611', name: 'Late Match', aadhaar, loans: [{ subHead: 'GRC 6111', pendingPrincipal: 10 }], subtotal: false }];
    const { batchId } = await upload(await sheetFile(custs));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    // Meanwhile the front desk registers someone with the same Aadhaar.
    const ho = await seedBranch(db, 'HO');
    const [walkIn] = await db.insert(customers).values({ cid: await nextCid(db), branchId: ho.id, fullName: 'Walk In', nameNormalised: 'walk in' }).returning();
    await db.insert(kycSecrets).values({
      customerId: walkIn!.id, kind: 'AADHAAR', ciphertext: `v2.${'x'.repeat(10)}`, last4: aadhaar.slice(-4), lookupHash: lookupHash('AADHAAR', aadhaar), createdBy: ops.id,
    });
    await expect(commitImport(db, md.actor, batchId)).rejects.toThrow(new RegExp(`Aadhaar of CID0611 was registered for ${walkIn!.cid} after the checks ran`));
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    expect(b!.status).toBe('FAILED');
    expect(await db.select().from(customers).where(eq(customers.cid, 'CID0611'))).toEqual([]);
    // Checks again: now a blocker that a person must decide.
    await runImportChecks(db, s3, it_.actor, batchId);
    const issue = (await queryImportIssues(db, it_.actor, batchId, { code: 'AADHAAR_ALREADY_REGISTERED' })).rows[0]!;
    expect(issue.severity).toBe('BLOCKER');
    await expect(acceptImport(db, md.actor, batchId, await version(batchId))).rejects.toThrow(/blocking issue/);
    // Minor 2: an ID number typed into the reason is not stored.
    await resolveImportIssue(db, it_.actor, issue.id, { action: 'ACCEPT', reason: 'Father and son; the sheet has the son ABCPE1234F' });
    const [decided] = await db.select().from(importIssues).where(eq(importIssues.id, issue.id));
    expect(decided!.resolution).toEqual({ action: 'ACCEPT', reason: 'Father and son; the sheet has the son ***' });
    await acceptImport(db, md.actor, batchId, await version(batchId));
    await commitImport(db, md.actor, batchId);
    const [imported] = await db.select().from(customers).where(eq(customers.cid, 'CID0611'));
    expect(imported!.riskFlags).toEqual(['IMPORTED_UNCHECKED', 'AADHAAR_UNVERIFIED', 'DUPLICATE_OVERRIDDEN']);
    expect(imported!.duplicateOverrideReason).toBe('Father and son; the sheet has the son ***');
  });
});

describe('m5: the commit re-check covers decided customers and numbers saved while it runs', () => {
  const walkIn = async (name: string, aadhaar: string) => {
    const [c] = await db.insert(customers).values({ cid: await nextCid(db), branchId: ops.actor.branchId, fullName: name, nameNormalised: name.toLowerCase() }).returning();
    await db.insert(kycSecrets).values({
      customerId: c!.id, kind: 'AADHAAR', ciphertext: `v2.${'x'.repeat(10)}`, last4: aadhaar.slice(-4), lookupHash: lookupHash('AADHAAR', aadhaar), createdBy: ops.id,
    });
    return c!;
  };

  it('"a different person" covers only the customer it was decided for: the same number registered for anyone else meanwhile fails the commit', async () => {
    const aadhaar = fakeAadhaar(62);
    const first = await walkIn('First Holder', aadhaar);
    const { batchId } = await upload(await sheetFile([{ cid: 'CID0621', name: 'Decided Person', aadhaar, loans: [{ subHead: 'GRC 6211', pendingPrincipal: 10 }], subtotal: false }]));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    const issue = (await queryImportIssues(db, it_.actor, batchId, { code: 'AADHAAR_ALREADY_REGISTERED' })).rows[0]!;
    await resolveImportIssue(db, it_.actor, issue.id, { action: 'ACCEPT', reason: `Not the same person as ${first.cid}` });
    await acceptImport(db, md.actor, batchId, await version(batchId));
    // Meanwhile someone else registers with the same number (a duplicate overridden at the front desk).
    const second = await walkIn('Second Holder', aadhaar);
    await expect(commitImport(db, md.actor, batchId)).rejects.toThrow(new RegExp(`Aadhaar of CID0621 was registered for ${second.cid} after the checks ran`));
    expect(await db.select().from(customers).where(eq(customers.cid, 'CID0621'))).toEqual([]);
  });

  it('a number being saved by an edit when the commit starts is waited for and seen (identity-vault lock)', async () => {
    const aadhaar = fakeAadhaar(63);
    const { batchId } = await upload(await sheetFile([{ cid: 'CID0631', name: 'Racing Person', aadhaar, loans: [{ subHead: 'GRC 6311', pendingPrincipal: 10 }], subtotal: false }]));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    const [editing] = await db.insert(customers).values({ cid: await nextCid(db), branchId: ops.actor.branchId, fullName: 'Edited Now', nameNormalised: 'edited now' }).returning();
    let release!: () => void;
    let saved = false;
    // An edit / document confirmation saving the same Aadhaar, not yet committed.
    const edit = db.transaction(async (tx) => {
      await storeKycSecret(tx, ops.actor, { customerId: editing!.id, kind: 'AADHAAR', value: aadhaar });
      saved = true;
      await new Promise<void>((r) => { release = r; });
    });
    while (!saved) await new Promise((r) => setTimeout(r, 5));
    let settled = false;
    const commit = commitImport(db, md.actor, batchId).finally(() => { settled = true; });
    commit.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
    expect(settled).toBe(false); // the commit waits for the edit
    release();
    await edit;
    await expect(commit).rejects.toThrow(new RegExp(`Aadhaar of CID0631 was registered for ${editing!.cid} after the checks ran`));
  });
});

describe('m10: import checks show who holds a number, so they use the duplicate-check budget', () => {
  it('each check run is audited as a duplicate lookup (with how many registered numbers it named) and counted per hour', async () => {
    const probe = await makeStaff(db, { roles: ['IT_ADMIN'] });
    const aadhaar = fakeAadhaar(66);
    const [holder] = await db.insert(customers).values({ cid: await nextCid(db), branchId: ops.actor.branchId, fullName: 'Probed Person', nameNormalised: 'probed person' }).returning();
    await db.insert(kycSecrets).values({
      customerId: holder!.id, kind: 'AADHAAR', ciphertext: `v2.${'x'.repeat(10)}`, last4: aadhaar.slice(-4), lookupHash: lookupHash('AADHAAR', aadhaar), createdBy: ops.id,
    });
    const { batchId } = await upload(await sheetFile([{ cid: 'CID0661', name: 'Probe Row', aadhaar, loans: [{ subHead: 'GRC 6611', pendingPrincipal: 10 }], subtotal: false }]), probe);
    await mapAll(batchId, probe);
    await updateSetting(db, md.actor, 'customers.limits', { revealsPerDay: 20, dedupeChecksPerHour: 2, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    try {
      await runImportChecks(db, s3, probe.actor, batchId);
      await runImportChecks(db, s3, probe.actor, batchId);
      await expect(runImportChecks(db, s3, probe.actor, batchId)).rejects.toThrow(/duplicate check 2 times in the last hour/);
    } finally {
      await updateSetting(db, md.actor, 'customers.limits', { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 });
    }
    const lookups = await db.select().from(auditLog).where(and(eq(auditLog.actorStaffId, probe.id), eq(auditLog.action, 'customers.dedupe_lookup')));
    expect(lookups.map((a) => a.after)).toEqual([{ via: 'IMPORT_CHECK', candidates: 1 }, { via: 'IMPORT_CHECK', candidates: 1 }]);
    expect(lookups.every((a) => a.entityType === 'import_batch' && a.entityId === batchId)).toBe(true);
  });
});

describe('m6: two CIDs with the same Aadhaar in one sheet never import silently', () => {
  it('both are marked "possible duplicate" with the other CID; leaving one out leaves the other unmarked', async () => {
    const aadhaar = fakeAadhaar(64);
    const pair: FakeCustomer[] = [
      { cid: 'CID0641', name: 'Twin One', aadhaar, loans: [{ subHead: 'GRC 6411', pendingPrincipal: 10 }], subtotal: false },
      { cid: 'CID0642', name: 'Twin Two', aadhaar, loans: [{ subHead: 'GRC 6421', pendingPrincipal: 10 }], subtotal: false },
    ];
    const { batchId } = await upload(await sheetFile(pair));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    expect((await queryImportIssues(db, it_.actor, batchId, { code: 'DUPLICATE_AADHAAR' })).rows).toHaveLength(1);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    await commitImport(db, md.actor, batchId);
    for (const [cid, other] of [['CID0641', 'CID0642'], ['CID0642', 'CID0641']] as const) {
      const [c] = await db.select().from(customers).where(eq(customers.cid, cid));
      expect(c!.riskFlags).toContain('DUPLICATE_OVERRIDDEN');
      expect(c!.duplicateOverrideReason).toBe(`Same Aadhaar as ${other} in the imported sheet`);
      const events = await db.select().from(customerEvents).where(and(eq(customerEvents.customerId, c!.id), eq(customerEvents.kind, 'DEDUPE_OVERRIDDEN')));
      expect(events.map((e) => e.summary)).toEqual([{ candidateCids: [other], reason: `Same Aadhaar as ${other} in the imported sheet`, importBatchId: batchId }]);
    }

    const solo = fakeAadhaar(65);
    const second: FakeCustomer[] = [
      { cid: 'CID0651', name: 'Kept One', aadhaar: solo, loans: [{ subHead: 'GRC 6511', pendingPrincipal: 10 }], subtotal: false },
      { cid: 'CID0652', name: 'Left Out', aadhaar: solo, loans: [{ subHead: 'GRC 6521', pendingPrincipal: 10 }], subtotal: false },
    ];
    const b2 = (await upload(await sheetFile(second))).batchId;
    await mapAll(b2);
    await runImportChecks(db, s3, it_.actor, b2);
    const dup = (await queryImportIssues(db, it_.actor, b2, { code: 'DUPLICATE_AADHAAR' })).rows[0]!;
    await resolveImportIssue(db, it_.actor, dup.id, { action: 'EXCLUDE', reason: 'Same person as CID0651' });
    await acceptImport(db, md.actor, b2, await version(b2));
    await commitImport(db, md.actor, b2);
    const kept = await db.select().from(customers).where(inArray(customers.cid, ['CID0651', 'CID0652']));
    expect(kept.map((c) => [c.cid, c.riskFlags.includes('DUPLICATE_OVERRIDDEN')])).toEqual([['CID0651', false]]);
  });
});

describe('import data is deleted after the retention period (minor 9 + m7)', () => {
  it('a committed batch keeps issues and totals; its row copies and its sealed file go once, audited once', async () => {
    const { purgeOldImportData } = await import('./imports');
    const custs = cleanCustomers(1, { firstCid: 711 });
    const { batchId } = await upload(await sheetFile(custs));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    await commitImport(db, md.actor, batchId);
    const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    const fileKey = `mmgc-files-test/${batch!.s3Key}`;
    expect(s3.objects.has(fileKey)).toBe(true);
    const issuesBefore = await db.select().from(importIssues).where(eq(importIssues.batchId, batchId));
    const rowsOf = () => db.select().from(importRows).where(eq(importRows.batchId, batchId));
    expect((await rowsOf()).some((r) => JSON.stringify(r.raw).includes('Customer'))).toBe(true);
    // Within the retention period nothing changes.
    expect(await purgeOldImportData(db, s3)).toEqual({ batches: 0, rows: 0 });
    expect(s3.objects.has(fileKey)).toBe(true);
    // 90 days later (the default) the row copies are emptied and the file deleted; issues, totals and positions stay.
    const later = new Date(Date.now() + 91 * 86_400_000);
    const r = await purgeOldImportData(db, s3, later);
    // (other batches of earlier tests in this file, committed or not, are purged too)
    expect(r.rows).toBeGreaterThanOrEqual((await rowsOf()).length);
    expect(s3.objects.has(fileKey)).toBe(false);
    for (const row of await rowsOf()) {
      expect(row.raw).toEqual({ purged: true });
      expect(row.normalised).toBeNull();
    }
    expect(await db.select().from(importIssues).where(eq(importIssues.batchId, batchId))).toHaveLength(issuesBefore.length);
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    expect(b!.committedTotals).not.toBeNull();
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.action, 'import.rowsPurged'), eq(auditLog.entityId, batchId)));
    expect(audits.map((a) => a.after)).toEqual([{ rows: (await rowsOf()).length, retentionDays: 90, fileDeleted: true, committed: true }]);
    // Run again: nothing left to do, no second audit row.
    expect(await purgeOldImportData(db, s3, later)).toEqual({ batches: 0, rows: 0 });
  });

  it('a batch never committed goes the same way, counted from its upload, and can no longer be checked or committed', async () => {
    const { purgeOldImportData } = await import('./imports');
    const { batchId } = await upload(await sheetFile(cleanCustomers(1, { firstCid: 721 })));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    const [batch] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    // Still inside the retention period (counted from the upload): kept.
    await purgeOldImportData(db, s3, new Date(Date.now() + 89 * 86_400_000));
    expect(s3.objects.has(`mmgc-files-test/${batch!.s3Key}`)).toBe(true);
    const r = await purgeOldImportData(db, s3, new Date(Date.now() + 91 * 86_400_000));
    expect(r.batches).toBeGreaterThanOrEqual(1);
    expect(s3.objects.has(`mmgc-files-test/${batch!.s3Key}`)).toBe(false);
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, 'import.rowsPurged'), eq(auditLog.entityId, batchId)));
    expect(audit!.after).toMatchObject({ fileDeleted: true, committed: false, retentionDays: 90 });
    for (const row of await db.select().from(importRows).where(eq(importRows.batchId, batchId))) expect(row.raw).toEqual({ purged: true });
    await expect(commitImport(db, md.actor, batchId)).rejects.toThrow('This import was cleared after the retention period. Upload the file again.');
    await expect(runImportChecks(db, s3, it_.actor, batchId)).rejects.toThrow('This import was cleared after the retention period. Upload the file again.');
  });
});

describe('commit edge cases', () => {
  it('an alias spelling already linked to someone else is reported, not overwritten', async () => {
    const custs: FakeCustomer[] = [{ cid: 'CID0951', name: 'Alias Case', loans: [{ subHead: 'GRC 9511', pendingPrincipal: 10, followBy: 'RAJAVEL' }], subtotal: false }];
    const { batchId } = await upload(await sheetFile(custs));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    const issue = (await queryImportIssues(db, it_.actor, batchId, { code: 'UNKNOWN_STAFF' })).rows[0]!;
    await resolveImportIssue(db, it_.actor, issue.id, { action: 'MAP_ALIAS', staffId: dheepak.id });
    // Meanwhile someone links the same spelling to another person.
    await db.insert(staffAliases).values({ alias: 'Rajavel', aliasNormalised: 'rajavel', staffId: md2.id });
    await acceptImport(db, md.actor, batchId, await version(batchId));
    const r = await commitImport(db, md.actor, batchId);
    expect(r.aliasesCreated).toBe(0);
    const [b] = await db.select().from(importBatches).where(eq(importBatches.id, batchId));
    expect((b!.committedTotals as { aliasConflicts: unknown[] }).aliasConflicts).toEqual([{ alias: 'RAJAVEL', existingStaffName: expect.any(String), chosenStaffName: 'DHEEPAK' }]);
    const [alias] = await db.select().from(staffAliases).where(eq(staffAliases.aliasNormalised, 'rajavel'));
    expect(alias!.staffId).toBe(md2.id);
  });

  it('a dry run while the same batch is being committed says so plainly', async () => {
    const custs = cleanCustomers(1, { firstCid: 960 });
    const { batchId } = await upload(await sheetFile(custs));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    const client = await t.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT 1 FROM import_batches WHERE id = $1 FOR UPDATE', [batchId]);
      await expect(dryRunImport(db, it_.actor, batchId)).rejects.toThrow(/being committed or tried right now/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect((await dryRunImport(db, it_.actor, batchId)).customersCreated).toBe(1);
  });
});

describe('CID lock order', () => {
  it('a registration running during the commit waits and continues above the highest imported CID', async () => {
    const custs = cleanCustomers(3, { firstCid: 20_001 });
    const { batchId } = await upload(await sheetFile(custs));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    const ho = await seedBranch(db, 'HO');
    const commit = commitImport(db, md.actor, batchId);
    // Wait until the commit holds the counter row (a NOWAIT lock attempt then fails with 55P03).
    for (let i = 0; i < 200; i++) {
      const locked = await t.pool.query(`BEGIN; SELECT 1 FROM counters WHERE name = 'customer.cid' FOR UPDATE NOWAIT`).then(() => false, (e: { code?: string }) => e.code === '55P03');
      await t.pool.query('ROLLBACK').catch(() => {});
      if (locked) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    // Registration-shaped: next CID then insert, in one transaction.
    const registration = db.transaction(async (tx) => {
      const cid = await nextCid(tx);
      await tx.insert(customers).values({ cid, branchId: ho.id, fullName: 'Walk In Later', nameNormalised: 'walk in later' });
      return cid;
    });
    const [r, cid] = await Promise.all([commit, registration]);
    expect(r.customersCreated).toBe(3);
    expect(Number(cid.slice(3))).toBeGreaterThan(20_003);
  });
});

describe('group decisions', () => {
  it('accepting all subtotal differences skips the ones that may hide a loan', async () => {
    const rows = [
      ['S.No', 'Type', 'CID', 'Name', 'Sub head', 'Pending principal', 'Pending int'],
      [1, 'GOLD', 'CID0901', 'A', 'GRC 9011', 100, 1],
      [null, null, null, null, null, 70, 9],
      [2, 'GOLD', 'CID0902', 'B', 'GRC 9021', 100, 1],
      [null, null, null, null, 'Total', 99, 1],
    ];
    const { batchId } = await upload(await buildXlsx([{ name: 'MASTER', rows }]));
    await mapAll(batchId);
    await runImportChecks(db, s3, it_.actor, batchId);
    const n = await resolveImportIssueGroup(db, it_.actor, { batchId, code: 'SUBTOTAL_MISMATCH', action: 'ACCEPT', reason: 'sheet subtotals are old' });
    expect(n).toBe(1);
    const open = await queryImportIssues(db, it_.actor, batchId, { code: 'SUBTOTAL_MISMATCH', status: 'open' });
    expect(open.rows.map((i) => i.rowNumber)).toEqual([3, 3]);
    await expect(resolveImportIssue(db, it_.actor, open.rows[0]!.id, { action: 'ACCEPT', reason: 'try' })).rejects.toThrow(/cannot just be accepted/);
    // An inferred subtotal is confirmed row by row, never in bulk.
    await expect(resolveImportIssueGroup(db, it_.actor, { batchId, code: 'IMPLICIT_SUBTOTAL', action: 'ACCEPT', reason: 'all subtotals' })).rejects.toThrow(/row by row/);
    const implicit = (await queryImportIssues(db, it_.actor, batchId, { code: 'IMPLICIT_SUBTOTAL' })).rows[0]!;
    expect(implicit.severity).toBe('BLOCKER');
    await resolveImportIssue(db, it_.actor, implicit.id, { action: 'ACCEPT', reason: 'yes, this row is a subtotal' });
  });
});

describe('sealed cells', () => {
  it('the AAD row index is batch-global: the same row number on two sheets never shares a binding', async () => {
    const a = cleanCustomers(1, { firstCid: 1101 });
    const b = cleanCustomers(1, { firstCid: 1201 });
    const bytes = await buildXlsx([{ name: 'MASTER', rows: masterRows(a) }, { name: 'GOLD OPEN', rows: masterRows(b) }]);
    const { batchId } = await upload(bytes);
    const s = await suggestImportMapping(db, s3, null, it_.actor, batchId);
    const columns: ColumnMapping = {};
    for (const x of s) (columns[x.sheet] ??= {})[x.header] = x.field;
    await confirmImportMapping(db, it_.actor, { batchId, columns, expectedVersion: await version(batchId), options: OPTIONS });
    await runImportChecks(db, s3, it_.actor, batchId);
    const rows = await db.select().from(importRows).where(eq(importRows.batchId, batchId));
    const first = (sheet: string) => rows.find((r) => r.sheet === sheet && r.kind === 'DATA' && r.rowNumber === 2)!;
    const m = first('MASTER').normalised as { rowIndex: number; aadhaarEnc: string };
    const g = first('GOLD OPEN').normalised as { rowIndex: number; aadhaarEnc: string };
    expect(m.rowIndex).not.toBe(g.rowIndex);
    expect(decryptSecret(m.aadhaarEnc, importCellAad(batchId, m.rowIndex, 'aadhaar'))).toBe(a[0]!.aadhaar);
    expect(() => decryptSecret(m.aadhaarEnc, importCellAad(batchId, g.rowIndex, 'aadhaar'))).toThrow();
    expect(() => decryptSecret(m.aadhaarEnc, importCellAad(batchId, m.rowIndex, 'pan'))).toThrow();
    const raw = first('GOLD OPEN').raw as Record<string, string>;
    expect(decryptSecret(raw.Aadhaar!, importCellAad(batchId, g.rowIndex, 'aadhaar'))).toBe(b[0]!.aadhaar);
  });
});

describe('performance', () => {
  it('5,000 loan rows: upload, check and commit', async () => {
    const custs = cleanCustomers(2600, { firstCid: 10_000 });
    const bytes = await sheetFile(custs);
    const t0 = Date.now();
    const { batchId } = await upload(bytes);
    await mapAll(batchId);
    const report = await runImportChecks(db, s3, it_.actor, batchId);
    expect(report.unresolvedBlockers).toBe(0);
    await acceptImport(db, md.actor, batchId, await version(batchId));
    const r = await commitImport(db, md.actor, batchId);
    const loansCount = custs.reduce((a, c) => a + c.loans.length, 0);
    expect(loansCount).toBeGreaterThanOrEqual(5000);
    expect(r).toMatchObject({ customersCreated: 2600, loansCreated: loansCount, mismatches: [] });
    expect(Date.now() - t0).toBeLessThan(120_000);
  }, 180_000);
});
