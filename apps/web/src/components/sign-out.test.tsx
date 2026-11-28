// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const logout = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/app/(auth)/login/actions', () => ({ logoutAction: logout }));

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
