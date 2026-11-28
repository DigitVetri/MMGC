// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messages from '../../../../../messages/en.json';

const update = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ updateSettingAction: update }));

import { CompanyForm, TemplatesForm } from './settings-forms';

beforeEach(() => { update.mockReset(); update.mockResolvedValue({ status: 'ok', message: 'Saved as a new version.' }); });
afterEach(cleanup);

const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">{ui}</NextIntlClientProvider>);

describe('settings forms', () => {
  it('send the version the card was showing so a stale save is refused', async () => {
    wrap(
      <CompanyForm
        value={{ name: 'MMGC', legalName: 'L', address: '', phone: '', gstin: '' }}
        meta={{ version: 5, updatedBy: 'Meena', updatedAt: '2026-11-27T04:00:00.000Z' }}
      />,
    );
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    const fd = update.mock.calls[0]![1] as FormData;
    expect(fd.get('expectedVersion')).toBe('5');
    expect(fd.get('key')).toBe('company');
  });

  it('the template preview fills only real sample placeholders (no prototype keys)', () => {
    wrap(
      <TemplatesForm
        value={{ reminder: 'Dear {name}, {constructor} {toString} {hasOwnProperty}' }}
        meta={{ version: 0, updatedBy: null, updatedAt: null }}
        placeholders={['name']}
      />,
    );
    expect(screen.getByText('Dear Srinivasan, {constructor} {toString} {hasOwnProperty}')).toBeTruthy();
  });
});
