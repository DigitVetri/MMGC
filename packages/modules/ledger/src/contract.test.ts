import { describe, expect, it } from 'vitest';
import * as ledger from './index';

describe('ledger contract', () => {
  it('exports the contract functions (track D implemented them)', () => {
    for (const fn of ['post', 'reverse', 'ensureAccount', 'listAccounts', 'accountBalance', 'listEntries', 'postDisbursal', 'postOpeningBalance'] as const) {
      expect(typeof ledger[fn]).toBe('function');
    }
  });
});
