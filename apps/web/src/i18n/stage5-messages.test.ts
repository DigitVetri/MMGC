// Stage 5 contracts: every takeover My-actions kind renders from its namespace's actionItems block with the contract's
// params (the home page shows '<namespace>.actionItems.<key>'), and the Stage 5 namespaces are loaded.
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { STAGE5_ACTION_ITEM_KINDS } from '@mmgc/platform';
import { messages, NAMESPACES } from './messages';

const PARAMS = { ref: 'TKO000001', lender: 'Indusind Bank', lotNo: 'LOT000001', hours: 7, customer: 'Kumar', setting: 'takeover.estimate', account: 'HDFC ··1234', reason: 'Frozen', days: 3 };

describe('Stage 5 messages', () => {
  it('every takeover kind has a message that uses its params', () => {
    const t = createTranslator({ locale: 'en', messages });
    for (const kind of STAGE5_ACTION_ITEM_KINDS) {
      const dot = kind.indexOf('.');
      const key = `${kind.slice(0, dot)}.actionItems.${kind.slice(dot + 1)}`;
      const text = t(key as never, PARAMS as never) as string;
      expect(text, kind).not.toContain('{');
      expect(text, kind).not.toBe(key);
    }
  });
  it('loads the Stage 5 namespaces', () => {
    for (const ns of ['takeover', 'takeovers', 'lenders', 'takeoverPayouts', 'moneyAtRisk', 'takeoverConversion', 'takeoverFunding', 'takeoverReports']) {
      expect(NAMESPACES, ns).toContain(ns);
    }
  });
  it('never says MMGC decided a rule (AM-16)', () => {
    const all = JSON.stringify(messages);
    expect(all).not.toMatch(/decided by MMGC|MMGC decided/i);
  });
});
