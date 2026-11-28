// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';
import { GLOBAL_SEARCH_KEY } from '@/lib/global-search';

const search = vi.hoisted(() => vi.fn(async (_input: { q: string }) => ({
  status: 'ok' as const,
  data: {
    customers: [{ id: 'c1', cid: 'CID0187', fullName: 'Kumar Ramasamy', nickname: null, branchName: 'Head Office', phoneMasked: '98XXXX3210' }],
    customersTotal: 1,
    staff: [{ id: 's1', name: 'Dheepak Collector', mobile: '9000000004', roles: ['COLLECTION' as const] }],
  },
})));
vi.mock('./actions', () => ({ globalSearchAction: search }));

import { GlobalSearch } from './global-search';

afterEach(() => { cleanup(); search.mockClear(); sessionStorage.clear(); });

const ui = () => (
  <NextIntlClientProvider locale="en" messages={messages}>
    <GlobalSearch canOpenStaff />
  </NextIntlClientProvider>
);

describe('GlobalSearch (/search)', () => {
  it('runs the text the shell handed over (by POST), shows customers and staff, and links customers to their panel', async () => {
    sessionStorage.setItem(GLOBAL_SEARCH_KEY, '9876543210');
    render(ui());
    await waitFor(() => expect(search).toHaveBeenCalledWith({ q: '9876543210' }));
    expect(sessionStorage.getItem(GLOBAL_SEARCH_KEY)).toBeNull();
    const customer = await screen.findByRole('link', { name: /Kumar Ramasamy/ });
    expect(customer.getAttribute('href')).toBe('/customers?open=CID0187');
    expect(screen.getByRole('link', { name: /Dheepak Collector/ }).getAttribute('href')).toBe('/admin/staff?open=s1');
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('9876543210');
  });

  it('searches from its own box, and asks for 2 letters first', async () => {
    render(ui());
    expect(search).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'K' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(await screen.findByText(messages.search.typeMore)).toBeTruthy();
    expect(search).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Kumar' } });
    fireEvent.submit(screen.getByRole('search'));
    await waitFor(() => expect(search).toHaveBeenCalledWith({ q: 'Kumar' }));
  });
});
