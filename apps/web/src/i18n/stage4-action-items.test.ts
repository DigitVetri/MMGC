// Stage 4 contracts: every custody / insurance My-actions kind renders from its namespace's actionItems block with the
// params the contract names (the home page shows '<namespace>.actionItems.<key>').
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { STAGE4_ACTION_ITEM_KINDS } from '@mmgc/platform';
import { messages } from './messages';

const PARAMS = { ref: 'HO000001', lotNo: 'LOT000001', setting: 'the weight tolerance', subHead: 'GRC 5970', coverage: 'Locker L1', policyNo: 'P-1', date: '30 Dec 2026', reason: 'no approved gold rate' };

describe('Stage 4 action-item messages', () => {
  it('every registered kind has a message that uses its params', () => {
    const t = createTranslator({ locale: 'en', messages });
    for (const kind of STAGE4_ACTION_ITEM_KINDS) {
      const dot = kind.indexOf('.');
      const key = `${kind.slice(0, dot)}.actionItems.${kind.slice(dot + 1)}`;
      const text = t(key as never, PARAMS as never) as string;
      expect(text, kind).not.toContain('{');
      expect(text, kind).not.toBe(key);
    }
    // 21: final review I5 added custody.openingToConfirm.
    expect(STAGE4_ACTION_ITEM_KINDS).toHaveLength(21);
  });
});
