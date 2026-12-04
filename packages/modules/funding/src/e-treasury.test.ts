// Stage 7 · E on a real database: the funding check at approval (PDF §11.2) — off until an MD sets the reserves; then
// available = bank + IPM + the branch's cash − reserves − prepared payouts − live earmarks; an approval that fits is
// earmarked for 24 h (so a second one cannot spend the same money), one that does not is refused and the Banker is asked
// to raise the shortfall; other request types only when funding.checkScope covers them; earmarks are never changed.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actionItems, customers, eq, fundingEarmarks, requests, sql } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { ensureAccount, post } from '@mmgc/ledger';
import { ForbiddenError, updateSetting } from '@mmgc/platform';
import { makeStaff, seedBranch, type TestStaff } from '@mmgc/platform/testing';
import { FundingShortError, assertFundedAtApproval, assertFundedAtPrepare, moneyAvailable } from '@mmgc/workflow';
import { raiseFundingShortfall, treasuryView } from './index';

let t: TestDb;
let md: TestStaff; let acc: TestStaff; let appraiser: TestStaff;
let branchId: string; let customerId: string;
let n = 0;
const rupees = (r: number) => BigInt(r) * 100n;

async function request(type: string, amountRupees: number) {
  n += 1;
  const [r] = await t.db.insert(requests).values({
    ref: `REQ9${String(n).padStart(5, '0')}`, type, chainVersion: 1, customerId, branchId, raisedBy: md.id,
    status: 'COMPLETED', closedAt: new Date(), amountPaise: rupees(amountRupees),
  } as typeof requests.$inferInsert).returning();
  return { id: r!.id, type, branchId, amountPaise: rupees(amountRupees) };
}
const approve = (r: Awaited<ReturnType<typeof request>>) => t.db.transaction((tx) => assertFundedAtApproval(tx, md.id, r));

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  [md, acc, appraiser] = await Promise.all([
    makeStaff(t.db, { roles: ['MD'], name: 'MD One' }), makeStaff(t.db, { roles: ['ACCOUNTS'], name: 'Accounts One' }), makeStaff(t.db, { roles: ['APPRAISER'], name: 'Appraiser One' }),
  ]);
  customerId = (await t.db.insert(customers).values({ cid: 'CID77700001', branchId, fullName: 'Customer E', nameNormalised: 'customer e' }).returning())[0]!.id;
  await ensureAccount(t.db, { code: 'BANK:E', name: 'MMGC current account', type: 'ASSET', kind: 'BANK', bankName: 'Sample Bank', bankAccountLast4: '1111' });
  await ensureAccount(t.db, { code: 'CASH:E', name: 'Branch cash', type: 'ASSET', kind: 'CASH', branchId });
  await ensureAccount(t.db, { code: 'OPENING:E', name: 'Opening', type: 'EQUITY', kind: 'OTHER' });
  await t.db.transaction((tx) => post(tx, md.actor, {
    kind: 'OPENING_BALANCE', businessDate: '2026-12-01', branchId, source: { type: 'test', id: randomUUID() }, narration: 'Opening money',
    entries: [
      { accountCode: 'BANK:E', side: 'DR', amountPaise: rupees(500000) }, { accountCode: 'CASH:E', side: 'DR', amountPaise: rupees(50000) },
      { accountCode: 'OPENING:E', side: 'CR', amountPaise: rupees(550000) },
    ],
  }));
}, 120_000);
afterAll(async () => { await t?.drop(); });

describe('Stage 7 · E — funding check and treasury', () => {
  it('is off until an MD sets the reserves: the approval passes, nothing is earmarked; the treasury says so', async () => {
    const r = await request('TAKEOVER', 900000);
    await approve(r);
    expect(await t.db.select().from(fundingEarmarks)).toHaveLength(0);
    const v = await treasuryView(t.db, acc.actor);
    expect(v.reservesSet).toBe(false);
    expect(v.totals).toMatchObject({ bankPaise: rupees(500000), cashPaise: rupees(50000) });
    await expect(treasuryView(t.db, appraiser.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('earmarks an approval that fits; refuses the next one that does not and asks the Banker to raise the shortfall', async () => {
    await updateSetting(t.db, md.actor, 'funding.reserves', { bankMinPaise: '10000000', cashPerBranchMinPaise: '1000000' });
    expect((await moneyAvailable(t.db, branchId))!.availablePaise).toBe(rupees(440000));
    const a = await request('TAKEOVER', 400000);
    await approve(a);
    const [e] = await t.db.select().from(fundingEarmarks).where(eq(fundingEarmarks.requestId, a.id));
    expect(e).toMatchObject({ amountPaise: rupees(400000), availablePaise: rupees(440000) });
    // Its own earmark does not count against itself (an approval re-checked); everyone else sees ₹40,000 left.
    expect((await moneyAvailable(t.db, branchId, a.id))!.availablePaise).toBe(rupees(440000));
    expect((await moneyAvailable(t.db, branchId))!.availablePaise).toBe(rupees(40000));

    const b = await request('TAKEOVER_FUNDING', 100000);
    const err = await approve(b).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(FundingShortError);
    expect((err as Error).message).toMatch(/short by ₹60,000/);
    expect(await t.db.select().from(fundingEarmarks).where(eq(fundingEarmarks.requestId, b.id))).toHaveLength(0);
    await raiseFundingShortfall(t.db, err as FundingShortError);
    await raiseFundingShortfall(t.db, err as FundingShortError);
    const items = await t.db.select().from(actionItems).where(eq(actionItems.kind, 'funding.shortfall'));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ assigneeRole: 'BANKER', entityId: b.id, href: '/funding/pledges/optimiser?amount=60000' });

    const v = await treasuryView(t.db, md.actor);
    expect(v.available).toMatchObject({ reservesPaise: rupees(100000), earmarkedPaise: rupees(400000), availablePaise: rupees(0) });
    // G: at payout prepare the approved request's own earmark is freed for it; the refused one is still short.
    await t.db.transaction((tx) => assertFundedAtPrepare(tx, a, a.amountPaise));
    await expect(t.db.transaction((tx) => assertFundedAtPrepare(tx, b, b.amountPaise))).rejects.toBeInstanceOf(FundingShortError);
  });

  it('checks other request types only when funding.checkScope covers them, from its amount up', async () => {
    const small = await request('GOLD_LOAN', 200000);
    await approve(small);
    expect(await t.db.select().from(fundingEarmarks).where(eq(fundingEarmarks.requestId, small.id))).toHaveLength(0);
    await updateSetting(t.db, md.actor, 'funding.checkScope', { types: ['GOLD_LOAN'], minPaise: '50000000' });
    await approve(await request('GOLD_LOAN', 1000)); // below ₹5,00,000: not checked
    await expect(approve(await request('GOLD_LOAN', 600000))).rejects.toBeInstanceOf(FundingShortError);
  });

  it('an expired earmark stops counting; earmarks are never changed or deleted', async () => {
    const [e] = await t.db.select().from(fundingEarmarks).limit(1);
    await expect(t.db.update(fundingEarmarks).set({ expiresAt: new Date() }).where(eq(fundingEarmarks.id, e!.id))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never changed/) } });
    await expect(t.db.delete(fundingEarmarks).where(eq(fundingEarmarks.id, e!.id))).rejects.toMatchObject({ cause: { message: expect.stringMatching(/never changed/) } });
    await t.db.execute(sql`ALTER TABLE funding_earmarks DISABLE TRIGGER funding_earmarks_guard`);
    await t.db.update(fundingEarmarks).set({ createdAt: new Date(Date.now() - 2 * 864e5), expiresAt: new Date(Date.now() - 1000) });
    await t.db.execute(sql`ALTER TABLE funding_earmarks ENABLE TRIGGER funding_earmarks_guard`);
    expect((await moneyAvailable(t.db, branchId))!.availablePaise).toBe(rupees(440000));
  });
});
