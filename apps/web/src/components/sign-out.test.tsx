// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const logout = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/app/(auth)/login/actions', () => ({ logoutAction: logout }));
const clearOffline = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/offline/sync-client', () => ({ signOutOfflineData: clearOffline }));

import { SignOutForm } from './sign-out';

afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); });

describe('SignOutForm', () => {
  it('clears the personal data the customers screens keep in this browser before signing out', () => {
    localStorage.setItem('mmgc.registration.draft.v1:staff-a', '{"fullName":"Kumar"}');
    localStorage.setItem('theme', 'dark');
    sessionStorage.setItem('mmgc.customers.search', '9876543210');
    sessionStorage.setItem('mmgc.search.global', 'Kumar');
    render(<SignOutForm label="Sign out" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(localStorage.getItem('mmgc.registration.draft.v1:staff-a')).toBeNull();
    expect(sessionStorage.getItem('mmgc.customers.search')).toBeNull();
    expect(sessionStorage.getItem('mmgc.search.global')).toBeNull();
    expect(localStorage.getItem('theme')).toBe('dark');
  });
});

describe('SignOutForm and the field app (Stage 4 integration)', () => {
  it('sends / keeps the offline queue (signOutOfflineData) and tells the service worker to forget /field, and signs out only after that', async () => {
    logout.mockClear();
    let finishClear: () => void = () => {};
    clearOffline.mockImplementationOnce(() => new Promise<void>((r) => { finishClear = r; }));
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true, value: { getRegistration: vi.fn(async () => ({ active: { postMessage } })) },
    });
    render(<SignOutForm label="Sign out" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(clearOffline).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: 'CLEAR' }));
    expect(logout).not.toHaveBeenCalled();
    finishClear();
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
  });

  it('signs out even when the browser has no service worker or storage', async () => {
    logout.mockClear();
    clearOffline.mockImplementationOnce(async () => { throw new Error('blocked'); });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
    render(<SignOutForm label="Sign out" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(logout).toHaveBeenCalledTimes(1));
  });
});
