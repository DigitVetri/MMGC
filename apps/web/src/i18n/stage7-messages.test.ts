// Stage 7: every funding My-actions kind renders from the funding namespace with the params the funding module sends.
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { STAGE7_ACTION_ITEM_KINDS } from '@mmgc/platform';
import { messages, NAMESPACES } from './messages';

const PARAMS = { ref: 'IPM0001', name: 'Meena Raj', date: '2027-12-03', type: 'NBFC', version: 2, grams: '0.250', subHead: 'GL-0001', lotNo: 'LOT-0001', time: '17:30', utr: 'UTR-0001', days: 30, nominee: 'K. Arun', oldRef: 'FD/112', amount: '₹60000' };

describe('Stage 7 messages', () => {
  it('every funding kind has a message that uses its params', () => {
    const t = createTranslator({ locale: 'en', messages });
    for (const kind of STAGE7_ACTION_ITEM_KINDS) {
      const dot = kind.indexOf('.');
      const key = `${kind.slice(0, dot)}.actionItems.${kind.slice(dot + 1)}`;
      const text = t(key as never, PARAMS as never) as string;
      expect(text, kind).not.toContain('{');
      expect(text, kind).not.toBe(key);
    }
  });
  it('loads the funding namespace', () => {
    expect(NAMESPACES).toContain('funding');
  });
});
