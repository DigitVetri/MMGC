// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';

const done = vi.hoisted(() => vi.fn(async (_p: unknown, _fd: FormData) => ({ status: 'error' as const, message: 'This item is already done or is not yours.' })));
vi.mock('./actions', () => ({ completeActionItemAction: done }));

import { MarkDone } from './mark-done';

afterEach(() => { cleanup(); done.mockClear(); });

describe('MarkDone (My actions)', () => {
  it('posts the item id with an idempotency key, names the item for screen readers, and shows a refusal', async () => {
    render(<NextIntlClientProvider locale="en" messages={messages}><MarkDone itemId="item-1" itemText="Check the PAN of CID0187" /></NextIntlClientProvider>);
    const button = screen.getByRole('button', { name: 'Mark done: Check the PAN of CID0187' });
    fireEvent.click(button);
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    const fd = done.mock.calls[0]![1];
    expect(fd.get('itemId')).toBe('item-1');
    expect(fd.get('idempotencyKey')).toBeTruthy();
    expect(await screen.findByText('This item is already done or is not yours.')).toBeTruthy();
  });
});
