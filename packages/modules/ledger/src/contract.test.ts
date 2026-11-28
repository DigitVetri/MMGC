import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '@mmgc/db/testing';
import { makeStaff } from '@mmgc/platform/testing';
import { accountBalance, ensureAccount, listAccounts, listEntries, post, postDisbursal, postOpeningBalance, reverse } from './index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.drop(); });

describe('ledger contract', () => {
  it('track D stubs throw "not implemented: 3a-D"', async () => {
    const { actor } = await makeStaff(t.db, { roles: ['ACCOUNTS'] });
    const draft = { kind: 'DISBURSAL' as const, businessDate: '2026-11-28', narration: 'x', branchId: 'b', entries: [] };
    const calls: Array<() => Promise<unknown>> = [
      () => post(t.db, null, draft), () => reverse(t.db, actor, { transactionId: 'x', reason: 'r', businessDate: '2026-11-28' }),
      () => ensureAccount(t.db, { code: 'SUSPENSE', name: 'Suspense', type: 'LIABILITY', kind: 'SUSPENSE' }),
      () => listAccounts(t.db, actor), () => accountBalance(t.db, actor, 'x'), () => listEntries(t.db, actor, {}),
    ];
    for (const c of calls) await expect(c()).rejects.toThrow(/not implemented: 3a-D/);
    expect(() => postDisbursal({
      loanId: 'l', subHead: 'GRC 1', concernId: 'c', concernCode: 'GRC', loanType: 'GOLD', branchId: 'b', businessDate: '2026-11-28',
      amountPaise: 1n, sourceAccountCode: 'CASH:HO', payoutId: 'p',
    })).toThrow(/not implemented: 3a-D/);
    expect(() => postOpeningBalance({
      loanId: 'l', subHead: 'GRC 1', concernId: 'c', concernCode: 'GRC', loanType: 'GOLD', branchId: 'b', businessDate: '2026-11-28',
      principalPaise: 1n, interestPaise: 0n, loanEventId: 'e',
    })).toThrow(/not implemented: 3a-D \(postOpeningBalance\)/);
  });
});
