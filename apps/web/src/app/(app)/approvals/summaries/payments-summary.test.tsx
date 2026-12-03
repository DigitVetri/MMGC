// Final review m-A2: the back-dated payment's approval summary shows the extra money and the customer's choice, so the
// approver signs off on every rupee the request carries.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { messages } from '@/i18n/messages';

const lookup = (ns: string) => (k: string) => {
  let cur: unknown = (messages as Record<string, unknown>)[ns];
  for (const part of k.split('.')) cur = (cur as Record<string, unknown> | undefined)?.[part];
  return typeof cur === 'string' ? cur : `${ns}.${k}`;
};
vi.mock('next-intl/server', () => ({
  getTranslations: async (ns: string) => lookup(ns),
  getFormatter: async () => ({ dateTime: (d: Date) => d.toISOString().slice(0, 10) }),
}));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));

const { PaymentRequestSummary } = await import('./payments-summary');

const data = (excessPaise: string, excessChoice: 'CUSTOMER_CREDIT' | 'REFUND' | null) => ({
  loanId: '0b6f3c1e-1f0a-4d6e-9a54-0c8f4f2b9a22', businessDate: '2026-12-01', amountPaise: '300000', mode: 'CASH', reference: null, proofDocumentId: null,
  quotedSplit: { interestPaise: '200000', penalPaise: '0', principalPaise: '0', feesPaise: '0' }, excessPaise, excessChoice, reason: 'Paid at the camp',
});
const html = async (d: unknown) => renderToStaticMarkup((await PaymentRequestSummary({ requestId: 'r', type: 'PAYMENT_BACKDATE', data: d, actor: {} as never }))!);

describe('PAYMENT_BACKDATE summary (m-A2)', () => {
  it('an excess: its amount and the customer’s choice are shown', async () => {
    const out = await html(data('100000', 'REFUND'));
    expect(out).toContain('data-testid="backdate-excess"');
    expect(out).toContain('Extra (more than the loan owes)');
    expect(out).toContain('Refund it to the customer');
  });
  it('no excess: no excess row', async () => {
    expect(await html(data('0', null))).not.toContain('backdate-excess');
  });
});
