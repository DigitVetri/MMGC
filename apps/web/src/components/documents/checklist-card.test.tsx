// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';
import type { ChecklistDto } from './types';

vi.mock('./actions', () => ({ markChecklistAction: vi.fn(async () => ({ status: 'ok', message: 'Checklist updated.' })), recordDocumentsRequestedAction: vi.fn() }));
import { ChecklistCard } from './checklist-card';

afterEach(cleanup);

const list = (status: 'NOT_MARKED' | 'WITH_US' | 'WITH_CUSTOMER', markedAt: string | null): ChecklistDto => ({
  requestType: 'REGISTRATION', label: 'Registration', missing: [], whatsappHref: null,
  items: [{ code: 'PAN', label: 'PAN card', required: false, status, hasDocument: false, markedByName: markedAt ? 'Arun' : null, markedAt }],
});
const ui = (c: ChecklistDto) => (
  <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata"><ChecklistCard customerId="c1" checklist={c} canMark /></NextIntlClientProvider>
);

describe('ChecklistCard', () => {
  it('shows the saved status again after a refresh brings a new one, and Save keeps its place', () => {
    const { rerender } = render(ui(list('NOT_MARKED', null)));
    fireEvent.click(screen.getByTestId('cl-REGISTRATION-PAN-WITH_US'));
    const save = screen.getByRole('button', { name: 'Save PAN card' });
    save.focus();
    rerender(ui(list('WITH_CUSTOMER', '2026-11-28T06:00:00.000Z')));
    expect((screen.getByTestId('cl-REGISTRATION-PAN-WITH_CUSTOMER') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId('cl-REGISTRATION-PAN-WITH_US') as HTMLInputElement).checked).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save PAN card' }));
  });
});
