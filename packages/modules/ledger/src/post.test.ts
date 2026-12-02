import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  actionItems, and, auditLog, concerns, count, customers, eq, importBatches, ledgerAccounts, ledgerEntries, ledgerTransactions, loanEvents, loans, sql,
} from '@mmgc/db';
import { TEST_SCHEME_CONFIG_V2, createTestDb, type TestDb } from '@mmgc/db/testing';
import { accrue, parseStoredSchemeConfig, type LedgerTransactionDraft } from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, TwoPersonViolation, ValidationError } from '@mmgc/platform';
import { makeStaff, seedBranch, seedConcern, type TestStaff } from '@mmgc/platform/testing';
import {
  accountBalance, addBankAccount, countPendingOpeningBalances, countReversedOpeningBalances, decideReversal, ensureAccount, ensureBranchCashAccount, getTransaction,
  listAccountBalances, listAccounts, listEntries, listReversalRequests, listTransactions, post, postLoanOpeningBalance, postPendingOpeningBalances,
  requestReversal, reverse, trialBalance,
} from './index';

// The importer always writes the opening-balance details (loanBalance / openingBalanceOf refuse a row without them).
const OB_PAYLOAD = { monthsDue: null, lastPaidDate: null, lastPaidPaise: null };
let t: TestDb;
let acc: TestStaff;
let acc2: TestStaff;
let md: TestStaff;
let ops: TestStaff;
let branchId: string;
let concernId: string;
const CODES = ['CASH:HO', 'BANK:MAIN', 'LOAN_PRINCIPAL:GRC:GOLD', 'INTEREST_INCOME:GRC:GOLD', 'SUSPENSE'] as const;

const draft = (over: Partial<LedgerTransactionDraft> = {}): LedgerTransactionDraft => ({
  kind: 'ADJUSTMENT', businessDate: '2026-11-28', narration: 'Test posting', branchId,
  entries: [
    { accountCode: 'LOAN_PRINCIPAL:GRC:GOLD', side: 'DR', amountPaise: 1_000n },
    { accountCode: 'CASH:HO', side: 'CR', amountPaise: 1_000n },
  ],
  ...over,
});
const counts = async () => {
  const [a] = await t.db.select({ n: count() }).from(ledgerTransactions);
  const [b] = await t.db.select({ n: count() }).from(ledgerEntries);
  return { txns: Number(a!.n), lines: Number(b!.n) };
};

beforeAll(async () => {
  t = await createTestDb();
  branchId = (await seedBranch(t.db)).id;
  concernId = (await seedConcern(t.db)).id;
  [acc, acc2, md, ops] = await Promise.all([
    makeStaff(t.db, { roles: ['ACCOUNTS'] }), makeStaff(t.db, { roles: ['ACCOUNTS'] }), makeStaff(t.db, { roles: ['MD'] }),
    makeStaff(t.db, { roles: ['OPERATIONS'] }),
  ]);
  await ensureBranchCashAccount(t.db, branchId);
  await ensureAccount(t.db, { code: 'BANK:MAIN', name: 'Main bank', type: 'ASSET', kind: 'BANK' });
  await ensureAccount(t.db, { code: 'LOAN_PRINCIPAL:GRC:GOLD', name: 'Gold principal', type: 'ASSET', kind: 'LOAN_PRINCIPAL', concernId, loanType: 'GOLD' });
  await ensureAccount(t.db, { code: 'INTEREST_INCOME:GRC:GOLD', name: 'Gold interest', type: 'INCOME', kind: 'INTEREST_INCOME', concernId, loanType: 'GOLD' });
  await ensureAccount(t.db, { code: 'SUSPENSE', name: 'Suspense', type: 'LIABILITY', kind: 'SUSPENSE' });
});
afterAll(async () => { await t.drop(); });

describe('post', () => {
  it('writes one balanced transaction with numbered lines and the poster', async () => {
    const r = await post(t.db, acc.actor, draft({ source: { type: 'test', id: 'x1' } }));
    const [txn] = await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, r.transactionId));
    expect(txn).toMatchObject({ kind: 'ADJUSTMENT', postedBy: acc.id, sourceType: 'test', sourceId: 'x1', txnNo: r.txnNo });
    const lines = await t.db.select().from(ledgerEntries).where(eq(ledgerEntries.transactionId, r.transactionId));
    expect(lines.map((l) => [l.lineNo, l.side, l.amountPaise])).toEqual([[1, 'DR', 1_000n], [2, 'CR', 1_000n]]);
  });
  it('actor null = the system', async () => {
    const r = await post(t.db, null, draft());
    const [txn] = await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.id, r.transactionId));
    expect(txn!.postedBy).toBeNull();
  });
  it('refuses unbalanced, single-line, zero and negative drafts before touching the DB', async () => {
    const before = await counts();
    const bad: LedgerTransactionDraft['entries'][] = [
      [{ accountCode: 'CASH:HO', side: 'DR', amountPaise: 10n }, { accountCode: 'SUSPENSE', side: 'CR', amountPaise: 9n }],
      [{ accountCode: 'CASH:HO', side: 'DR', amountPaise: 10n }],
      [{ accountCode: 'CASH:HO', side: 'DR', amountPaise: 0n }, { accountCode: 'SUSPENSE', side: 'CR', amountPaise: 0n }],
      [{ accountCode: 'CASH:HO', side: 'DR', amountPaise: -5n }, { accountCode: 'SUSPENSE', side: 'CR', amountPaise: -5n }],
      [],
    ];
    for (const entries of bad) await expect(post(t.db, acc.actor, draft({ entries }))).rejects.toBeInstanceOf(ValidationError);
    await expect(post(t.db, acc.actor, draft({ businessDate: '28-11-2026' }))).rejects.toBeInstanceOf(ValidationError);
    await expect(post(t.db, acc.actor, draft({ narration: '  ' }))).rejects.toBeInstanceOf(ValidationError);
    expect(await counts()).toEqual(before);
  });
  it('a correction is a reversal, never a REVERSAL posted directly', async () => {
    await expect(post(t.db, acc.actor, draft({ kind: 'REVERSAL' }))).rejects.toThrow(/reversal/i);
  });
  it('refuses an unknown or closed account and leaves nothing behind', async () => {
    const before = await counts();
    await expect(post(t.db, acc.actor, draft({ entries: [
      { accountCode: 'CASH:HO', side: 'DR', amountPaise: 5n }, { accountCode: 'BANK:NOPE', side: 'CR', amountPaise: 5n },
    ] }))).rejects.toBeInstanceOf(NotFoundError);
    const closed = await ensureAccount(t.db, { code: 'BANK:CLOSED', name: 'Closed', type: 'ASSET', kind: 'BANK' });
    await t.db.update(ledgerAccounts).set({ active: false }).where(eq(ledgerAccounts.id, closed.id));
    await expect(post(t.db, acc.actor, draft({ entries: [
      { accountCode: 'CASH:HO', side: 'DR', amountPaise: 5n }, { accountCode: 'BANK:CLOSED', side: 'CR', amountPaise: 5n },
    ] }))).rejects.toThrow(/closed/);
    expect(await counts()).toEqual(before);
  });
  it('a DB failure on a later line rolls back the whole posting (no partial posting)', async () => {
    const before = await counts();
    await expect(post(t.db, acc.actor, draft({ entries: [
      { accountCode: 'CASH:HO', side: 'DR', amountPaise: 5n },
      { accountCode: 'SUSPENSE', side: 'CR', amountPaise: 5n, loanId: '00000000-0000-4000-8000-000000000000' }, // FK violation
    ] }))).rejects.toThrow();
    expect(await counts()).toEqual(before);
  });
  it('inside a business transaction: a later failure undoes the posting; a caught posting failure keeps the rest', async () => {
    const before = await counts();
    await expect(t.db.transaction(async (tx) => {
      await post(tx, acc.actor, draft());
      throw new Error('booking failed later');
    })).rejects.toThrow('booking failed later');
    expect(await counts()).toEqual(before);
    // The savepoint: a failed post inside a transaction does not poison the outer transaction.
    await t.db.transaction(async (tx) => {
      await expect(post(tx, acc.actor, draft({ entries: [
        { accountCode: 'CASH:HO', side: 'DR', amountPaise: 5n },
        { accountCode: 'SUSPENSE', side: 'CR', amountPaise: 5n, loanId: '00000000-0000-4000-8000-000000000000' },
      ] }))).rejects.toThrow();
      await post(tx, acc.actor, draft());
    });
    expect((await counts()).txns).toBe(before.txns + 1);
  });
  it('the DB refuses lines added to a committed posting (created_txid guard)', async () => {
    const r = await post(t.db, acc.actor, draft());
    const [cash] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, 'CASH:HO'));
    await expect(t.db.insert(ledgerEntries).values([
      { transactionId: r.transactionId, lineNo: 3, accountId: cash!.id, side: 'DR', amountPaise: 1n },
      { transactionId: r.transactionId, lineNo: 4, accountId: cash!.id, side: 'CR', amountPaise: 1n },
    ])).rejects.toThrow();
  });
});

describe('property: double entry', () => {
  const amount = fc.bigInt({ min: 1n, max: 10n ** 12n });
  /** A random balanced draft: random debit lines, and credit lines that split the same total. */
  const balancedDraft = fc
    .tuple(
      fc.array(fc.tuple(fc.constantFrom(...CODES), amount), { minLength: 1, maxLength: 4 }),
      fc.array(fc.constantFrom(...CODES), { minLength: 1, maxLength: 4 }),
    )
    .map(([debits, creditCodes]) => {
      const total = debits.reduce((a, [, x]) => a + x, 0n);
      const n = BigInt(creditCodes.length);
      const parts = creditCodes.map((c, i) => ({ code: c, amt: i === 0 ? total - (total / n) * (n - 1n) : total / n })).filter((p) => p.amt > 0n);
      return draft({
        entries: [
          ...debits.map(([code, a]) => ({ accountCode: code, side: 'DR' as const, amountPaise: a })),
          ...parts.map((p) => ({ accountCode: p.code, side: 'CR' as const, amountPaise: p.amt })),
        ],
      });
    })
    .filter((d) => d.entries.length >= 2);

  it('random balanced postings keep the trial balance at zero and every balance derived', async () => {
    await fc.assert(fc.asyncProperty(fc.array(balancedDraft, { minLength: 1, maxLength: 4 }), async (drafts) => {
      for (const d of drafts) await post(t.db, acc.actor, d);
      const tb = await trialBalance(t.db, acc.actor);
      expect(tb.debitPaise).toBe(tb.creditPaise);
      // Per-account balances (from the view) sum to zero when signed as debit − credit.
      const all = await listAccountBalances(t.db, md.actor);
      expect(all.reduce((s, a) => s + a.debitPaise - a.creditPaise, 0n)).toBe(0n);
      // And every per-transaction sum is balanced at the DB.
      const unbalanced = await t.db.execute(sql`SELECT transaction_id FROM ledger_entries GROUP BY transaction_id
        HAVING SUM(CASE WHEN side = 'DR' THEN amount_paise ELSE -amount_paise END) <> 0 OR count(*) < 2`);
      expect(unbalanced.rows).toEqual([]);
    }), { numRuns: 15 });
  });

  it('no partial posting survives a failure at any line (property)', async () => {
    await fc.assert(fc.asyncProperty(balancedDraft, fc.nat(), fc.boolean(), async (d, at, viaAccount) => {
      const before = await counts();
      const i = at % d.entries.length;
      const broken = d.entries.map((e, j) => (j !== i ? e : viaAccount
        ? { ...e, accountCode: 'BANK:DOES_NOT_EXIST' }
        : { ...e, loanId: '00000000-0000-4000-8000-000000000000' }));
      await expect(post(t.db, acc.actor, { ...d, entries: broken })).rejects.toThrow();
      // A failure after a successful post in the same business transaction also leaves nothing.
      await expect(t.db.transaction(async (tx) => { await post(tx, acc.actor, d); throw new Error('later step failed'); })).rejects.toThrow();
      expect(await counts()).toEqual(before);
    }), { numRuns: 20 });
  });
});

describe('reverse', () => {
  it('mirrors every line, links the original, and brings the balances back', async () => {
    const [cashRow] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, 'CASH:HO'));
    const before = await accountBalance(t.db, acc.actor, cashRow!.id);
    const orig = await post(t.db, acc.actor, draft({ entries: [
      { accountCode: 'LOAN_PRINCIPAL:GRC:GOLD', side: 'DR', amountPaise: 700n },
      { accountCode: 'CASH:HO', side: 'CR', amountPaise: 500n },
      { accountCode: 'SUSPENSE', side: 'CR', amountPaise: 200n, memo: 'split' },
    ] }));
    const mid = await accountBalance(t.db, acc.actor, cashRow!.id);
    expect(mid.balancePaise).toBe(before.balancePaise - 500n);
    const r = await reverse(t.db, md.actor, { transactionId: orig.transactionId, reason: 'Posted twice', businessDate: '2026-11-29' });
    const detail = await getTransaction(t.db, acc.actor, r.transactionId);
    expect(detail).toMatchObject({ kind: 'REVERSAL', reversesId: orig.transactionId, reversesTxnNo: orig.txnNo, reason: 'Posted twice', businessDate: '2026-11-29' });
    expect(detail.lines.map((l) => [l.accountCode, l.side, l.amountPaise, l.memo])).toEqual([
      ['LOAN_PRINCIPAL:GRC:GOLD', 'CR', 700n, null], ['CASH:HO', 'DR', 500n, null], ['SUSPENSE', 'DR', 200n, 'split'],
    ]);
    expect((await getTransaction(t.db, acc.actor, orig.transactionId)).reversedBy).toEqual({ id: r.transactionId, txnNo: r.txnNo });
    expect((await accountBalance(t.db, acc.actor, cashRow!.id)).balancePaise).toBe(before.balancePaise);
  });
  it('one reversal per posting; a reversal is never reversed; a reason is required; not before the original', async () => {
    const orig = await post(t.db, acc.actor, draft());
    const r = await reverse(t.db, md.actor, { transactionId: orig.transactionId, reason: 'Wrong account', businessDate: '2026-11-28' });
    await expect(reverse(t.db, md.actor, { transactionId: orig.transactionId, reason: 'Again', businessDate: '2026-11-28' })).rejects.toBeInstanceOf(ConflictError);
    await expect(reverse(t.db, md.actor, { transactionId: r.transactionId, reason: 'Undo the undo', businessDate: '2026-11-28' })).rejects.toBeInstanceOf(ValidationError);
    const other = await post(t.db, acc.actor, draft());
    await expect(reverse(t.db, md.actor, { transactionId: other.transactionId, reason: ' ', businessDate: '2026-11-28' })).rejects.toBeInstanceOf(ValidationError);
    await expect(reverse(t.db, md.actor, { transactionId: other.transactionId, reason: 'Too early', businessDate: '2026-11-27' })).rejects.toBeInstanceOf(ValidationError);
    await expect(reverse(t.db, md.actor, { transactionId: '00000000-0000-4000-8000-000000000000', reason: 'x y z', businessDate: '2026-11-28' })).rejects.toBeInstanceOf(NotFoundError);
  });
  it('two concurrent reversals of one posting: exactly one wins (DB unique)', async () => {
    const orig = await post(t.db, acc.actor, draft());
    const res = await Promise.allSettled([1, 2].map(() => reverse(t.db, md.actor, { transactionId: orig.transactionId, reason: 'Race', businessDate: '2026-11-28' })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((res.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
  });
});

describe('reversal requests (two people)', () => {
  it('Accounts asks with a reason, an MD approves, and the reversal is posted', async () => {
    const orig = await post(t.db, acc.actor, draft());
    await requestReversal(t.db, acc.actor, { transactionId: orig.transactionId, reason: 'Entered on the wrong day' });
    await expect(requestReversal(t.db, acc2.actor, { transactionId: orig.transactionId, reason: 'Me too' })).rejects.toBeInstanceOf(ConflictError);
    const open = await listReversalRequests(t.db, md.actor);
    expect(open.find((r) => r.transactionId === orig.transactionId)).toMatchObject({ reason: 'Entered on the wrong day', requestedById: acc.id, txnNo: orig.txnNo });
    // Only an MD decides, and never the person who asked.
    await expect(decideReversal(t.db, acc2.actor, { transactionId: orig.transactionId, decision: 'APPROVE' })).rejects.toBeInstanceOf(ForbiddenError);
    const mdAndAccounts = await makeStaff(t.db, { roles: ['MD', 'ACCOUNTS'] });
    const own = await post(t.db, acc.actor, draft());
    await requestReversal(t.db, mdAndAccounts.actor, { transactionId: own.transactionId, reason: 'Mine' });
    await expect(decideReversal(t.db, mdAndAccounts.actor, { transactionId: own.transactionId, decision: 'APPROVE' })).rejects.toBeInstanceOf(TwoPersonViolation);
    const r = await decideReversal(t.db, md.actor, { transactionId: orig.transactionId, decision: 'APPROVE' }, '2026-11-30');
    const detail = await getTransaction(t.db, acc.actor, r.reversal!.transactionId);
    expect(detail).toMatchObject({ kind: 'REVERSAL', reason: 'Entered on the wrong day', businessDate: '2026-11-30', postedBy: md.id });
    expect((await listReversalRequests(t.db, md.actor)).find((x) => x.transactionId === orig.transactionId)).toBeUndefined();
    const audits = await t.db.select().from(auditLog).where(eq(auditLog.entityId, orig.transactionId)).orderBy(auditLog.seq);
    expect(audits.map((a) => a.action)).toEqual(['ledger.reversal_requested', 'ledger.reversed']);
  });
  it('an MD can reject; the request closes and nothing is posted', async () => {
    const orig = await post(t.db, acc.actor, draft());
    await requestReversal(t.db, acc.actor, { transactionId: orig.transactionId, reason: 'Not sure' });
    const before = await counts();
    expect(await decideReversal(t.db, md.actor, { transactionId: orig.transactionId, decision: 'REJECT', note: 'It is right' })).toEqual({ reversal: null });
    expect(await counts()).toEqual(before);
    const [item] = await t.db.select().from(actionItems).where(eq(actionItems.entityId, orig.transactionId));
    expect(item!.doneBy).toBe(md.id);
  });
  it('refuses a loan payout disbursal, a reversal, and people without ledger.reverse.request', async () => {
    const payoutPosting = await post(t.db, acc.actor, draft({ kind: 'DISBURSAL', source: { type: 'payout', id: 'p1' } }));
    await expect(requestReversal(t.db, acc.actor, { transactionId: payoutPosting.transactionId, reason: 'Undo the loan' })).rejects.toThrow(/loan/);
    await expect(requestReversal(t.db, ops.actor, { transactionId: payoutPosting.transactionId, reason: 'x y z' })).rejects.toBeInstanceOf(ForbiddenError);
  });
  it('3b (review I7): a servicing posting is never reversed from the ledger screen — only through its servicing reversal', async () => {
    for (const [kind, type] of [['PAYMENT', 'payment'], ['INTEREST_CHARGE', 'payment'], ['CLOSURE', 'loan_event'], ['GOLD_PURCHASE', 'gold_purchase'], ['ADJUSTMENT', 'request']] as const) {
      const p = await post(t.db, acc.actor, draft({ kind, source: { type, id: crypto.randomUUID() } }));
      await expect(requestReversal(t.db, acc.actor, { transactionId: p.transactionId, reason: 'Undo it' }), kind).rejects.toThrow(/servicing reversal/);
    }
    // A plain adjustment (no servicing source) can still be asked for.
    const plain = await post(t.db, acc.actor, draft());
    await requestReversal(t.db, acc.actor, { transactionId: plain.transactionId, reason: 'Entered twice' });
  });
  it('D-2: only Accounts ask (ledger.reverse.request); only an MD decides (ledger.reverse.approve) — never their own request', async () => {
    const orig = await post(t.db, acc.actor, draft());
    const oh = await makeStaff(t.db, { roles: ['OH'] });
    const comp = await makeStaff(t.db, { roles: ['COMPLIANCE'] });
    for (const who of [oh, comp, md]) {
      await expect(requestReversal(t.db, who.actor, { transactionId: orig.transactionId, reason: 'Wrong day' })).rejects.toBeInstanceOf(ForbiddenError);
    }
    await requestReversal(t.db, acc.actor, { transactionId: orig.transactionId, reason: 'Wrong day' });
    await expect(decideReversal(t.db, oh.actor, { transactionId: orig.transactionId, decision: 'APPROVE' })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('accounts and reads', () => {
  it('ensureAccount is idempotent and refuses a different type or an impossible kind/type', async () => {
    const a = await ensureAccount(t.db, { code: 'SUSPENSE', name: 'Suspense again', type: 'LIABILITY', kind: 'SUSPENSE' });
    const b = await ensureAccount(t.db, { code: 'SUSPENSE', name: 'Suspense', type: 'LIABILITY', kind: 'SUSPENSE' });
    expect(a).toEqual(b);
    await expect(ensureAccount(t.db, { code: 'SUSPENSE', name: 'S', type: 'ASSET', kind: 'SUSPENSE' })).rejects.toBeInstanceOf(ConflictError);
    await expect(ensureAccount(t.db, { code: 'CASH:X', name: 'Cash', type: 'INCOME', kind: 'CASH', branchId })).rejects.toBeInstanceOf(ValidationError);
    await expect(ensureAccount(t.db, { code: 'bad code', name: 'x', type: 'ASSET', kind: 'OTHER' })).rejects.toBeInstanceOf(ValidationError);
  });
  it('balances are signed by account type', async () => {
    // A fresh income account (the property tests post random lines to the shared ones).
    await ensureAccount(t.db, { code: 'FEE_INCOME:GRC:GOLD', name: 'Fees', type: 'INCOME', kind: 'FEE_INCOME', concernId, loanType: 'GOLD' });
    const r = await post(t.db, acc.actor, draft({ entries: [
      { accountCode: 'CASH:HO', side: 'DR', amountPaise: 300n }, { accountCode: 'FEE_INCOME:GRC:GOLD', side: 'CR', amountPaise: 300n },
    ] }));
    const lines = (await getTransaction(t.db, acc.actor, r.transactionId)).lines;
    const income = await accountBalance(t.db, acc.actor, lines[1]!.accountId);
    expect(income.balancePaise).toBe(income.creditPaise - income.debitPaise);
    expect(income).toMatchObject({ debitPaise: 0n, creditPaise: 300n, balancePaise: 300n });
  });
  it('lists accounts, entries (newest first, filtered, paged) and transactions; needs ledger.view', async () => {
    expect((await listAccounts(t.db, acc.actor)).map((a) => a.code)).toEqual(expect.arrayContaining([...CODES]));
    const [cashRow] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, 'CASH:HO'));
    const page = await listEntries(t.db, acc.actor, { accountId: cashRow!.id, pageSize: 3 });
    expect(page.rows).toHaveLength(3);
    expect(page.total).toBeGreaterThan(3);
    expect(page.rows.every((r) => r.accountCode === 'CASH:HO')).toBe(true);
    expect(page.rows[0]!.txnNo).toBeGreaterThanOrEqual(page.rows[2]!.txnNo);
    expect((await listEntries(t.db, acc.actor, { from: '2030-01-01' })).rows).toEqual([]);
    const txns = await listTransactions(t.db, acc.actor, { pageSize: 5 });
    expect(txns.rows).toHaveLength(5);
    expect(txns.rows[0]!.amountPaise > 0n).toBe(true);
    for (const call of [() => listAccounts(t.db, ops.actor), () => listEntries(t.db, ops.actor, {}), () => trialBalance(t.db, ops.actor),
      () => accountBalance(t.db, ops.actor, cashRow!.id), () => getTransaction(t.db, ops.actor, txns.rows[0]!.id)]) {
      await expect(call()).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
  it('addBankAccount: MD only, keeps the last 4 digits, audited', async () => {
    await expect(addBankAccount(t.db, acc.actor, { name: 'Current', bankName: 'IOB', last4: '1234' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(addBankAccount(t.db, md.actor, { name: 'Current', bankName: 'IOB', last4: '123456' })).rejects.toBeInstanceOf(ValidationError);
    const r = await addBankAccount(t.db, md.actor, { name: 'Current', bankName: 'IOB', last4: '1234' });
    const [row] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, r.id));
    expect(row).toMatchObject({ kind: 'BANK', type: 'ASSET', bankName: 'IOB', bankAccountLast4: '1234', createdBy: md.id });
    expect(r.code).toMatch(/^BANK:[0-9a-f-]{36}$/);
  });
});

describe('imported loans: opening balances', () => {
  let loanId: string;
  beforeAll(async () => {
    const [cust] = await t.db.insert(customers).values({ cid: 'CID9001', branchId, fullName: 'Imported', nameNormalised: 'imported' }).returning();
    const [batch] = await t.db.insert(importBatches).values({
      fileName: 'x.xlsx', fileSha256: 'd'.repeat(64), s3Key: 'imports/x', mime: 'application/vnd.ms-excel', sizeBytes: 1, uploadedBy: md.id,
    }).returning();
    const [l] = await t.db.insert(loans).values({
      customerId: cust!.id, concernId, type: 'GOLD', subHead: 'GRC 5970', principalPaise: 10_000_000n, source: 'IMPORT', importBatchId: batch!.id,
    }).returning();
    loanId = l!.id;
    await t.db.insert(loanEvents).values({
      loanId, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-04-01', principalPaise: 10_000_000n, interestPaise: 250_000n, payload: OB_PAYLOAD, importBatchId: batch!.id,
    });
    const [zero] = await t.db.insert(loans).values({
      customerId: cust!.id, concernId, type: 'GOLD', subHead: 'GRC 5971', principalPaise: 0n, source: 'IMPORT', importBatchId: batch!.id,
    }).returning();
    await t.db.insert(loanEvents).values({ loanId: zero!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-04-01', payload: OB_PAYLOAD, importBatchId: batch!.id });
  });
  it('posts DR principal + interest receivable / CR opening equity once per loan (idempotent, also concurrently)', async () => {
    expect(await countPendingOpeningBalances(t.db, md.actor)).toBe(1);
    const res = await Promise.all([1, 2, 3].map(() => postLoanOpeningBalance(t.db, null, loanId)));
    const posted = res.filter(Boolean);
    expect(posted).toHaveLength(1);
    const d = await getTransaction(t.db, md.actor, posted[0]!.transactionId);
    expect(d).toMatchObject({ kind: 'OPENING_BALANCE', businessDate: '2026-04-01', loanId, sourceType: 'loan_event' });
    expect(d.lines.map((l) => [l.accountCode, l.side, l.amountPaise])).toEqual([
      ['LOAN_PRINCIPAL:GRC:GOLD', 'DR', 10_000_000n], ['INTEREST_RECEIVABLE:GRC:GOLD', 'DR', 250_000n], ['OPENING_EQUITY:GRC', 'CR', 10_250_000n],
    ]);
    expect(await postLoanOpeningBalance(t.db, null, loanId)).toBeNull();
    expect(await countPendingOpeningBalances(t.db, md.actor)).toBe(0);
    const [eqAcc] = await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, 'OPENING_EQUITY:GRC'));
    expect(eqAcc).toMatchObject({ kind: 'OTHER', type: 'EQUITY', concernId });
  });
  it('A (PER_STATEMENT): the ledger interest equals the engine interest exactly — the rounding is in it, never added again', async () => {
    // The loan above, under a PER_STATEMENT scheme anchored at its as-of date: on that day the engine's interest is the
    // imported pending interest (no ROUNDING line on top), and that is exactly what the opening posting carries.
    const perStatement = parseStoredSchemeConfig({ ...TEST_SCHEME_CONFIG_V2, roundingApplies: 'PER_STATEMENT' });
    const events = await t.db.select().from(loanEvents).where(eq(loanEvents.loanId, loanId));
    const a = accrue(events, perStatement, '2026-04-01', { openingAnchor: { kind: 'AS_OF_DATE' } });
    const [txn] = await t.db.select({ id: ledgerTransactions.id }).from(ledgerTransactions)
      .where(and(eq(ledgerTransactions.kind, 'OPENING_BALANCE'), eq(ledgerTransactions.loanId, loanId)));
    const d = await getTransaction(t.db, md.actor, txn!.id);
    const interestLine = d.lines.find((l) => l.accountCode.startsWith('INTEREST_RECEIVABLE:'))!;
    expect(interestLine.amountPaise).toBe(a.interestPaise);
    expect(a.interestPaise + a.penalPaise + a.principalPaise).toBe(a.totalPaise);
    // No posting ever names a rounding account: 3a posts principal and opening figures only (3b's interest postings
    // must post accrual.interestPaise, which already includes the rounding adjustment).
    expect(d.lines.some((l) => l.accountCode.startsWith('ROUNDING'))).toBe(false);
  });
  it('each posting is audited in its own transaction', async () => {
    const audits = await t.db.select().from(auditLog).where(and(eq(auditLog.action, 'ledger.opening_balance_posted'), eq(auditLog.entityId, loanId)));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ principalPaise: '10000000', interestPaise: '250000' });
  });
  it('postPendingOpeningBalances: MD; a failing loan is counted and the run goes on; zero balances are not counted', async () => {
    await expect(postPendingOpeningBalances(t.db, acc.actor)).rejects.toBeInstanceOf(ForbiddenError);
    const [bad] = await t.db.insert(concerns).values({ code: 'BAD', name: 'Bad concern' }).returning();
    // An account with the opening-equity code but another type makes ensureAccount refuse this concern's loans.
    await ensureAccount(t.db, { code: 'OPENING_EQUITY:BAD', name: 'Wrong', type: 'ASSET', kind: 'OTHER', concernId: bad!.id });
    const [cust] = await t.db.select().from(customers).where(eq(customers.cid, 'CID9001'));
    const [batch] = await t.db.select().from(importBatches).limit(1);
    const mk = async (concern: string, subHead: string) => {
      const [l] = await t.db.insert(loans).values({ customerId: cust!.id, concernId: concern, type: 'GOLD', subHead, principalPaise: 500n, source: 'IMPORT', importBatchId: batch!.id }).returning();
      await t.db.insert(loanEvents).values({ loanId: l!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: '2026-04-01', principalPaise: 500n, payload: OB_PAYLOAD, importBatchId: batch!.id });
      return l!.id;
    };
    await mk(bad!.id, 'BAD 1');
    const good = await mk(concernId, 'GRC 5972');
    expect(await postPendingOpeningBalances(t.db, md.actor)).toEqual({ posted: 1, skipped: 0, failed: 1 });
    expect(await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.loanId, good))).toHaveLength(1);
    // Next run: the posted loan is done, the zero-balance loan is never counted, the bad one fails again.
    expect(await postPendingOpeningBalances(t.db, md.actor)).toEqual({ posted: 0, skipped: 0, failed: 1 });
    const totals = await t.db.select().from(auditLog).where(eq(auditLog.action, 'ledger.opening_balances_posted')).orderBy(auditLog.seq);
    expect(totals.map((a) => a.after)).toEqual([{ posted: 1, skipped: 0, failed: 1 }, { posted: 0, skipped: 0, failed: 1 }]);
  });
  it('I-2: a reversed opening balance is consumed — neither a run nor a direct call posts it again; it is counted as reversed', async () => {
    const [orig] = await t.db.select().from(ledgerTransactions).where(eq(ledgerTransactions.loanId, loanId));
    const pending = await countPendingOpeningBalances(t.db, md.actor);
    const reversed = await countReversedOpeningBalances(t.db, md.actor);
    await reverse(t.db, md.actor, { transactionId: orig!.id, reason: 'Import corrected', businessDate: '2026-11-28' });
    // Not "pending" again: it needs a corrected figure (a new event), not the same figures posted a second time.
    expect(await countPendingOpeningBalances(t.db, md.actor)).toBe(pending);
    expect(await countReversedOpeningBalances(t.db, md.actor)).toBe(reversed + 1);
    expect(await postLoanOpeningBalance(t.db, null, loanId)).toBeNull();
    // The bulk run does not pick it up either (the BAD concern's loan still fails, as before).
    expect(await postPendingOpeningBalances(t.db, md.actor)).toEqual({ posted: 0, skipped: 0, failed: 1 });
    const obs = await t.db.select().from(ledgerTransactions).where(and(eq(ledgerTransactions.kind, 'OPENING_BALANCE'), eq(ledgerTransactions.loanId, loanId)));
    expect(obs).toHaveLength(1);
    await expect(countReversedOpeningBalances(t.db, ops.actor)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
