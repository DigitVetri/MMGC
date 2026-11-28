// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messages from '../../messages/en.json';
import ErrorPage from './error';
import { GlobalErrorBody } from '@/components/error-screen';

afterEach(cleanup);

describe('error boundaries', () => {
  it('the page error screen explains in plain English and offers Try again and My actions', () => {
    const reset = vi.fn();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <ErrorPage error={Object.assign(new Error('boom: secret detail'), { digest: 'abc123' })} reset={reset} />
        </NextIntlClientProvider>,
      );
    } finally { spy.mockRestore(); }
    expect(screen.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeTruthy();
    expect(screen.queryByText(/secret detail/)).toBeNull();
    expect(screen.getByText('Reference: abc123')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Go to My actions' }).getAttribute('href')).toBe('/');
  });

  it('the global error screen works without the root layout (its own messages)', () => {
    const reset = vi.fn();
    render(<GlobalErrorBody error={new Error('x')} reset={reset} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reset).toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Go to My actions' })).toBeTruthy();
  });
});
