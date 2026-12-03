// @vitest-environment jsdom
// Track E: how EMIs are paid (product owner, 3 Dec 2026) — at the counter (cash, UPI, bank transfer) or by automatic bank
// debit, which is optional and shown prominently so staff offer it to the customer (set up in Stage 11); no cheques.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';
import { EmiRepaymentNote } from './repayment-note';

afterEach(cleanup);

describe('EmiRepaymentNote', () => {
  it('names the counter modes, offers automatic bank debit as optional and refuses cheques', () => {
    render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata"><EmiRepaymentNote /></NextIntlClientProvider>);
    const note = screen.getByRole('region', { name: 'How the customer pays the EMIs' });
    expect(within(note).getByText(/cash, UPI or bank transfer/)).toBeTruthy();
    expect(within(note).getByText('Automatic bank debit (optional):')).toBeTruthy();
    expect(within(note).getByText(/Offer it to the customer/)).toBeTruthy();
    expect(within(note).getByText('Cheques and post-dated cheques are not accepted.')).toBeTruthy();
  });
});
