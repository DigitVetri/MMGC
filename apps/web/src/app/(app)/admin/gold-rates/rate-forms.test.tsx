// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messages from '../../../../../messages/en.json';

const decide = vi.hoisted(() => vi.fn(async () => ({ status: 'ok' as const })));
vi.mock('./actions', () => ({ decideRateAction: decide, proposeRateAction: vi.fn() }));

import { DecideButtons, RateChange } from './rate-forms';

afterEach(() => { cleanup(); decide.mockClear(); });

const ui = () => (
  <NextIntlClientProvider locale="en" messages={messages}>
    <DecideButtons id="r1" purity="916 · 22K" rate="₹7,240.00" />
  </NextIntlClientProvider>
);
const decisions = () => decide.mock.calls.map((c) => String((c as unknown as [unknown, FormData])[1].get('decision')));

describe('DecideButtons', () => {
  it('approving needs a second, explicit confirmation that names the purity and rate', async () => {
    render(ui());
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(decide).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, approve 916 · 22K at ₹7,240.00' })); });
    expect(decisions()).toEqual(['APPROVE']);
  });

  it('pressing Enter in the reason box never approves', async () => {
    render(ui());
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const reason = screen.getByLabelText('Reason (optional)');
    fireEvent.change(reason, { target: { value: 'Rate looks wrong' } });
    await act(async () => { fireEvent.submit(reason.closest('form')!); });
    expect(decisions()).not.toContain('APPROVE');
    expect(screen.queryByRole('button', { name: /Yes, approve/ })).toBeNull();
  });

  it('rejecting sends REJECT with the reason', async () => {
    render(ui());
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    fireEvent.change(screen.getByLabelText('Reason (optional)'), { target: { value: 'Typo' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reject this rate' })); });
    expect(decisions()).toEqual(['REJECT']);
    expect(String((decide.mock.calls[0] as unknown as [unknown, FormData])[1].get('note'))).toBe('Typo');
  });
});

describe('RateChange (shown beside Approve)', () => {
  const show = (changeBps: number | null) => render(
    <NextIntlClientProvider locale="en" messages={messages}><RateChange changeBps={changeBps} /></NextIntlClientProvider>,
  );
  it('shows a small fall with its sign and no warning', () => {
    show(-50);
    expect(screen.getByText(/Change from current rate: -0\.5%/)).toBeTruthy();
    expect(screen.queryByText(/big change/)).toBeNull();
  });
  it('warns on a big change', () => {
    show(500);
    expect(screen.getByText(/Change from current rate: \+5%/)).toBeTruthy();
    expect(screen.getByText(/This is a big change/)).toBeTruthy();
  });
  it('says there is no current rate to compare with', () => {
    show(null);
    expect(screen.getByText('No current rate to compare with.')).toBeTruthy();
  });
});
