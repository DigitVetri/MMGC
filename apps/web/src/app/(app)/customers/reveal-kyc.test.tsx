// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';

const reveal = vi.hoisted(() => vi.fn(async () => ({ status: 'ok' as const, data: { secretId: 's1', secret: '234123412346' } })));
vi.mock('./actions', () => ({ revealKycAction: reveal }));

import { REVEAL_SHOW_MS, RevealKyc } from './reveal-kyc';

afterEach(() => { cleanup(); reveal.mockClear(); vi.useRealTimers(); });

const ui = () => (
  <NextIntlClientProvider locale="en" messages={messages}>
    <RevealKyc customerId="c1" secretId="s1" masked="XXXX XXXX 2346" label="Aadhaar" />
  </NextIntlClientProvider>
);

async function showIt() {
  fireEvent.click(screen.getByRole('button', { name: 'Show full Aadhaar number' }));
  fireEvent.change(screen.getByLabelText('Why do you need the full number?'), { target: { value: 'Bank asked to confirm' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show number' })); });
  expect(screen.getByText('234123412346')).toBeTruthy();
}

describe('RevealKyc', () => {
  it('Hide drops the value from the screen and the form state (a new reveal needs a new reason)', async () => {
    render(ui());
    await showIt();
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('234123412346')).toBeNull();
    expect(screen.getByText('XXXX XXXX 2346')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show full Aadhaar number' })).toBeTruthy();
    expect(document.body.innerHTML).not.toContain('234123412346');
  });

  it('hides by itself after a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(ui());
    await showIt();
    await act(async () => { vi.advanceTimersByTime(REVEAL_SHOW_MS + 10); });
    expect(screen.queryByText('234123412346')).toBeNull();
  });
});
