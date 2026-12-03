// Stage 5 contracts — lending hooks: the KYC hard block helper, the unavailable-account rule (never offered, refused at
// prepare / check — the DB repeats it, schema.stage5.test.ts) and the read-only funding snapshot (show only, DV 5.068).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { branches, customers, eq, ledgerAccounts, ledgerEntries, ledgerTransactions } from '@mmgc/db';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { payoutSourceAccounts } from '@mmgc/ledger';
import { ValidationError } from '@mmgc/platform';
import { makeStaff } from '@mmgc/platform/testing';
import { KYC_NOT_VERIFIED_FOR_PAYOUT_MESSAGE, SOURCE_UNAVAILABLE_MESSAGE, assertKycVerifiedForPayout, assertSourceAvailable, fundingSnapshot } from './payout';

let t: TestDb;
let branchId: string;
let other: string;
let bankA: string;
let bankB: string;
let cash: string;
let otherCash: string;
beforeAll(async () => {
  t = await createTestDb();
  branchId = (await t.db.insert(branches).values({ code: 'S5', name: 'Branch S5' }).returning())[0]!.id;
  other = (await t.db.insert(branches).values({ code: 'S6', name: 'Branch S6' }).returning())[0]!.id;
  const acct = async (code: string, kind: 'BANK' | 'CASH', b: string | null, extra = {}) =>
    (await t.db.insert(ledgerAccounts).values({ code, name: code, type: 'ASSET', kind, branchId: b, ...extra }).returning())[0]!.id;
  bankA = await acct('BANK:S5A', 'BANK', null, { bankAccountLast4: '1111' });
  const accounts = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
  bankB = await acct('BANK:S5B', 'BANK', null, { bankAccountLast4: '2222', unavailable: true, unavailableReason: 'Frozen by the bank', unavailableAt: new Date(),
    unavailableBy: accounts.id });
  cash = await acct('CASH:S5', 'CASH', branchId);
  otherCash = await acct('CASH:S6', 'CASH', other);
  const equity = await acct('BANK:S5EQ', 'BANK', null); // a balancing bank account for the test posting
  await t.db.transaction(async (tx) => {
  const [x] = await tx.insert(ledgerTransactions).values({ kind: 'ADJUSTMENT', businessDate: '2026-12-03', narration: 'Opening cash', branchId }).returning();
  // ₹5,000 into bank A, ₹5,000 out of the balancing account.
  await tx.insert(ledgerEntries).values([
    { transactionId: x!.id, lineNo: 1, accountId: bankA, side: 'DR', amountPaise: 500_000n },
    { transactionId: x!.id, lineNo: 2, accountId: equity, side: 'CR', amountPaise: 500_000n },
  ]);
  });
});
afterAll(async () => { await t.drop(); });

describe('KYC hard block (decision 28 Nov — no override)', () => {
  it('refuses while Aadhaar is unverified or an imported record is unchecked; passes otherwise', async () => {
    const mk = async (flags: string[], i: number) => (await t.db.insert(customers).values({ cid: `CID95${i}0`, branchId, fullName: `C${i}`, nameNormalised: `c${i}`, riskFlags: flags }).returning())[0]!.id;
    await expect(assertKycVerifiedForPayout(t.db, await mk(['AADHAAR_UNVERIFIED'], 1))).rejects.toThrow(KYC_NOT_VERIFIED_FOR_PAYOUT_MESSAGE);
    await expect(assertKycVerifiedForPayout(t.db, await mk(['IMPORTED_UNCHECKED'], 2))).rejects.toThrow(ValidationError);
    await expect(assertKycVerifiedForPayout(t.db, await mk(['NAME_MISMATCH'], 3))).resolves.toBeUndefined();
  });
});

describe('unavailable MMGC accounts (PO v6 stage5 Q1)', () => {
  it('are never offered and are refused by the service', async () => {
    const offered = (await payoutSourceAccounts(t.db, branchId)).map((a) => a.id);
    expect(offered).toContain(bankA);
    expect(offered).not.toContain(bankB);
    expect(() => assertSourceAvailable({ unavailable: true })).toThrow(SOURCE_UNAVAILABLE_MESSAGE);
    expect(() => assertSourceAvailable({ unavailable: false })).not.toThrow();
  });
});

describe('fundingSnapshot (show only)', () => {
  it('lists every bank account and this branch\'s cash, balances, unavailable marked; covers = usable and ≥ the amount', async () => {
    const s = await fundingSnapshot(t.db, { branchId, amountPaise: 400_000n });
    const byId = new Map(s.accounts.map((a) => [a.accountId, a]));
    expect(byId.get(bankA)).toMatchObject({ balancePaise: 500_000n, covers: true, unavailable: false, last4: '1111' });
    expect(byId.get(bankB)).toMatchObject({ unavailable: true, covers: false, unavailableReason: 'Frozen by the bank' });
    expect(byId.get(cash)).toMatchObject({ balancePaise: 0n, covers: false });
    expect(byId.has(otherCash)).toBe(false);
    expect(s.usablePaise).toBe(0n + 500_000n - 500_000n + 0n); // bank A 5,000 + balancing −5,000 + cash 0 (bank B left out)
    expect(await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, bankB))).toHaveLength(1);
  });
});
