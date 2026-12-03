// Stage 6: every risk My-actions kind renders from the risk namespace with the params the collection module sends.
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { STAGE6_ACTION_ITEM_KINDS } from '@mmgc/platform';
import { messages, NAMESPACES } from './messages';

const PARAMS = { loanNo: 'GRC 5970', band: 'Watch', ltv: '93.75', setting: 'risk.ltvBasis', since: '2026-12-02', count: 4, amount: '₹5,000', paid: '₹0', date: '2026-12-05', time: '18:00', note: 'UPI on the 1st', kind: 'BEFORE_DUE', language: 'ta', ref: 'MC000001', deadline: '10-12-2026', next: 'RECOVERY', names: 'marginCall.trigger', step: 'FIRST_NOTICE' };

describe('Stage 6 messages', () => {
  it('every risk kind has a message that uses its params', () => {
    const t = createTranslator({ locale: 'en', messages });
    for (const kind of STAGE6_ACTION_ITEM_KINDS) {
      const dot = kind.indexOf('.');
      const key = `${kind.slice(0, dot)}.actionItems.${kind.slice(dot + 1)}`;
      const text = t(key as never, PARAMS as never) as string;
      expect(text, kind).not.toContain('{');
      expect(text, kind).not.toBe(key);
    }
  });
  it('loads the Stage 6 namespaces', () => {
    for (const ns of ['risk', 'dashboard', 'collection', 'reminders']) expect(NAMESPACES, ns).toContain(ns);
  });
});
