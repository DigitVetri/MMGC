// Stage 7 · F: profit per loan — worked examples of the formula, then on a real database: every term "not set" until
// the MD settings exist (never ₹0); income from the loan's own postings (a waiver nets it down); cost of funds at the
// average cost of money; flat staff cost by loan type; expected loss by the latest risk band; roll-up totals = Σ loans.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customers, importBatches, loanRevaluations, loans } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { addDays, contribution, costOfFundsPaise, expectedLossPaise, todayIST } from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import { loanProfit, loanProfits, rollUpProfits } from './index';

describe('Stage 7 · F — the formula', () => {
  it('cost of funds = lent × rate × days / 365; expected loss = lent × bps; contribution only when every term is known', () => {
    // ₹1,00,000 at 12 % for 73 days = 1,00,000 × 0.12 × 73/365 = ₹2,400.
    expect(costOfFundsPaise(10_000_000n, 1200, 73)).toBe(240_000n);
    expect(costOfFundsPaise(10_000_000n, 1200, 0)).toBe(0n);
    // ₹1,00,000 × 1.5 % = ₹1,500.
    expect(expectedLossPaise(10_000_000n, 150)).toBe(150_000n);
    const known = contribution({ income: { paise: 500_000n, note: '' }, costOfFunds: { paise: 240_000n, note: '' }, staffCost: { paise: 50_000n, note: '' }, expectedLoss: { paise: 150_000n, note: '' } });
    expect(known.contributionPaise).toBe(60_000n); // 5,000 − 2,400 − 500 − 1,500 = ₹600
    const part = contribution({ income: { paise: 500_000n, note: '' }, costOfFunds: { paise: null, note: '' }, staffCost: { paise: 50_000n, note: '' }, expectedLoss: { paise: 150_000n, note: '' } });
    expect(part).toMatchObject({ contributionPaise: null, knownPaise: 300_000n });
  });
});

let t: TestDb;
let md: TestStaff; let oh: TestStaff; let acc: TestStaff;
const L: Record<'a' | 'b', string> = { a: '', b: '' };
const today = todayIST();

beforeAll(async () => {
  t = await createTestDb();
  const branchId = (await seedBranch(t.db)).id;
  const grc = await seedConcern(t.db, 'GRC');
  [md, oh, acc] = await Promise.all([makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['OH'], name: 'OH One', branchId }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' })]);
  const [c] = await t.db.insert(customers).values({ cid: 'CID55500001', branchId, fullName: 'Customer F', nameNormalised: 'customer f' }).returning();
  const [b] = await t.db.insert(importBatches).values({
    fileName: 'f.xlsx', fileSha256: randomBytes(32).toString('hex'), s3Key: 'imports/f', mime: 'application/octet-stream', sizeBytes: 1, status: 'COMMITTED',
    uploadedBy: md.id, acceptedBy: md.id, acceptedAt: new Date(), committedBy: md.id, committedAt: new Date(),
  }).returning();
  for (const [k, sub, lent] of [['a', 'GRC 9001', 10_000_000n], ['b', 'GRC 9002', 20_000_000n]] as const) {
    const [l] = await t.db.insert(loans).values({ customerId: c!.id, concernId: grc.id, type: 'GOLD', subHead: sub, principalPaise: lent, source: 'IMPORT', importBatchId: b!.id, loanDate: addDays(today, -73), createdBy: md.id } as typeof loans.$inferInsert).returning();
    L[k] = l!.id;
  }
  await ensureAccount(t.db, { code: 'INTEREST_RECEIVABLE:GRC:GOLD', name: 'Interest receivable', type: 'ASSET', kind: 'INTEREST_RECEIVABLE', concernId: grc.id, loanType: 'GOLD' });
  await ensureAccount(t.db, { code: 'INTEREST_INCOME:GRC:GOLD', name: 'Interest income', type: 'INCOME', kind: 'INTEREST_INCOME', concernId: grc.id, loanType: 'GOLD' });
  const charge = (loanId: string, kind: 'INTEREST_CHARGE' | 'WAIVER', paise: bigint) => t.db.transaction((tx) => post(tx, acc.actor, {
    kind, businessDate: today, branchId, loanId, source: { type: 'test', id: randomUUID() }, narration: kind,
    entries: kind === 'INTEREST_CHARGE'
      ? [{ accountCode: 'INTEREST_RECEIVABLE:GRC:GOLD', side: 'DR', amountPaise: paise }, { accountCode: 'INTEREST_INCOME:GRC:GOLD', side: 'CR', amountPaise: paise }]
      : [{ accountCode: 'INTEREST_INCOME:GRC:GOLD', side: 'DR', amountPaise: paise }, { accountCode: 'INTEREST_RECEIVABLE:GRC:GOLD', side: 'CR', amountPaise: paise }],
  } as never));
  await charge(L.a, 'INTEREST_CHARGE', 500_000n); // ₹5,000 accrued on A
  await charge(L.b, 'INTEREST_CHARGE', 900_000n); // ₹9,000 on B, of which ₹1,000 waived
  await charge(L.b, 'WAIVER', 100_000n);
  await t.db.insert(loanRevaluations).values({
    loanId: L.a, customerId: c!.id, businessDate: today, trigger: 'MANUAL', rateSetKey: 'k1', rateIds: [], valueKnown: true, valuePaise: 12_000_000n, marketValuePaise: 12_000_000n,
    owedPaise: 10_500_000n, ltvBps: 8750, band: 1, bands: { limitsBps: [8500, 9000, 9500], labels: ['Safe', 'Watch', 'High', 'Critical'] }, basis: {},
  } as never);
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 7 · F — profit per loan on a real database', () => {
  it('MDs and OH only; with nothing set every cost term is "not set" and the contribution incomplete', async () => {
    await expect(loanProfits(t.db, acc.actor)).rejects.toBeInstanceOf(ForbiddenError);
    const p = await loanProfit(t.db, oh.actor, L.a);
    expect(p.income.paise).toBe(500_000n);
    expect(p).toMatchObject({ costOfFunds: { paise: null, note: 'costNotSet' }, staffCost: { paise: null, note: 'staffNotSet' }, expectedLoss: { paise: null, note: 'lossNotSet' }, contributionPaise: null, daysOut: 73 });
    expect((await loanProfit(t.db, md.actor, L.b)).income.paise).toBe(800_000n); // ₹9,000 − ₹1,000 waived
  });

  it('with the settings: average cost, flat staff cost, the band\'s loss; a loan with no revaluation stays incomplete; roll-up = Σ loans', async () => {
    // Own capital only (no investors or pledges here): ₹10,00,000 at 12 % → average 12 %.
    await updateSetting(t.db, md.actor, 'funding.ownCapital', { amountPaise: '100000000', costBpsPerYear: 1200 });
    await updateSetting(t.db, md.actor, 'profit.staffCost', { method: 'FLAT_PER_LOAN', perLoanPaise: { GOLD: '50000', UNSECURED: null, BIKE: null, CAR: null } });
    await updateSetting(t.db, md.actor, 'profit.expectedLossTable', { bpsByBand: [50, 150, 400, 800] });
    const a = await loanProfit(t.db, md.actor, L.a);
    // A: ₹5,000 − ₹2,400 (1,00,000 × 12 % × 73/365) − ₹500 − ₹1,500 (band 1 "Watch" at 1.5 %) = ₹600.
    expect(a).toMatchObject({ costOfFunds: { paise: 240_000n }, staffCost: { paise: 50_000n }, expectedLoss: { paise: 150_000n }, contributionPaise: 60_000n });
    const b = await loanProfit(t.db, md.actor, L.b);
    // B: ₹8,000 − ₹4,800 − ₹500 = ₹2,700 known; no revaluation → loss not known → incomplete.
    expect(b).toMatchObject({ costOfFunds: { paise: 480_000n }, expectedLoss: { paise: null, note: 'noBand' }, contributionPaise: null, knownPaise: 270_000n });
    const { rows } = await loanProfits(t.db, md.actor);
    const [g] = rollUpProfits(rows, 'concern');
    expect(g).toMatchObject({ loans: 2, incomplete: 1, incomePaise: 1_300_000n, costOfFundsPaise: 720_000n, staffCostPaise: 100_000n, expectedLossPaise: 150_000n, knownPaise: 330_000n });
    expect(rollUpProfits(rows, 'month')).toHaveLength(1);
  });
});
