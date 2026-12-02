// Stage 3b contracts: every servicing / purchase / EMI / policy My-actions kind renders from its namespace's actionItems
// block with the params the contract names (the home page shows '<namespace>.actionItems.<key>').
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { ACTION_ITEM_KINDS, ACTION_ITEM_KIND_PATTERN, STAGE3B_ACTION_ITEM_KINDS } from '@mmgc/platform';
import { messages } from './messages';

const PARAMS = {
  ref: 'REQ000001', subHead: 'GRC 5970', customer: 'Kumar', amount: '₹1,000.00', concern: 'GRC', lotNo: 'LOT000001', date: '1 Dec 2026', no: 3,
  count: 2, kind: 'PAYMENT_RECEIPT', scheme: 'GL1 (Gold) v1',
};

describe('Stage 3b action-item messages', () => {
  it('every registered kind has a message that uses its params', () => {
    const t = createTranslator({ locale: 'en', messages });
    for (const kind of STAGE3B_ACTION_ITEM_KINDS) {
      const dot = kind.indexOf('.');
      const key = `${kind.slice(0, dot)}.actionItems.${kind.slice(dot + 1)}`;
      const text = t(key as never, PARAMS as never) as string;
      expect(text, kind).not.toContain('{');
      expect(text, kind).not.toBe(key);
    }
    expect(STAGE3B_ACTION_ITEM_KINDS).toHaveLength(10);
  });
  // H: `topUp.offer` was registered but refused at runtime by the pattern (and the DB check) — every kind must match it.
  it('every registered kind matches the kind pattern the service and the DB check enforce', () => {
    for (const kind of Object.keys(ACTION_ITEM_KINDS)) expect(kind, kind).toMatch(ACTION_ITEM_KIND_PATTERN);
  });
});
