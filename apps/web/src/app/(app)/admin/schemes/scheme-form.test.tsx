// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messages from '../../../../../messages/en.json';

const create = vi.hoisted(() => vi.fn());
const addVersion = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('./actions', () => ({ createSchemeAction: create, addSchemeVersionAction: addVersion, setSchemeActiveAction: vi.fn() }));

import { SchemeForm } from './scheme-form';

beforeEach(() => {
  create.mockReset(); create.mockResolvedValue({ status: 'ok', message: '' });
  addVersion.mockReset(); addVersion.mockResolvedValue({ status: 'ok', message: '' });
});
afterEach(cleanup);

function setup() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SchemeForm mode="create" concerns={[{ id: 'c1', code: 'GRC' }]} purities={[{ ppt: 916, label: '916 · 22K' }, { ppt: 750, label: '750 · 18K' }]} />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'X' } });
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'X' } });
  fireEvent.change(screen.getByLabelText('Interest rate (%)'), { target: { value: '3' } });
  fireEvent.change(screen.getByLabelText('Maximum loan-to-value (%)'), { target: { value: '75' } });
  fireEvent.change(screen.getByLabelText('916 · 22K'), { target: { value: '6,500' } });
}
const submit = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create scheme' })); });
const describedBy = (el: HTMLElement) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent;

describe('SchemeForm errors', () => {
  it('puts server errors next to the field they belong to and keeps the rest in the alert', async () => {
    create.mockResolvedValue({
      status: 'error', message: 'Please correct the highlighted fields.',
      fieldErrors: { 'loanPerGramPaise.916': 'Rate is too low', tenureMonths: 'Tenure is too long', penalBasis: 'Pick a basis', _: 'Something general' },
    });
    setup();
    await submit();
    expect(describedBy(screen.getByLabelText('916 · 22K'))).toBe('Rate is too low');
    expect(describedBy(screen.getByLabelText('Tenure (months)'))).toBe('Tenure is too long');
    expect(describedBy(screen.getByLabelText('Penal interest is charged on'))).toBe('Pick a basis');
    const alert = screen.getAllByRole('alert').map((a) => a.textContent).join(' ');
    expect(alert).toContain('Something general');
  });

  it('shows a bad per-purity rate beside that input without calling the server', async () => {
    setup();
    fireEvent.change(screen.getByLabelText('750 · 18K'), { target: { value: 'abc' } });
    await submit();
    expect(create).not.toHaveBeenCalled();
    expect(describedBy(screen.getByLabelText('750 · 18K'))).toBeTruthy();
    expect(screen.getByLabelText('916 · 22K').getAttribute('aria-invalid')).toBe('false');
  });

  it('rejects non-whole numbers for days with a message naming the field', async () => {
    setup();
    fireEvent.change(screen.getByLabelText('Minimum days charged'), { target: { value: '1.5' } });
    await submit();
    expect(create).not.toHaveBeenCalled();
    expect(describedBy(screen.getByLabelText('Minimum days charged'))).toContain('Minimum days charged');
  });

  it('a new version sends the version it was based on, and the loan per gram under loanPerGramPaise', async () => {
    const config = {
      interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'CALENDAR', partMonth: 'ROUND_UP', minimumDays: 15, graceDays: 7,
      penalRateBps: 0, penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: 7500,
      loanPerGramPaise: { '916': '650000' }, emiMethod: null,
    } as const;
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <SchemeForm mode="version" schemeId="s1" nextVersion={4} loanType="GOLD" config={config} concerns={[]} purities={[{ ppt: 916, label: '916 · 22K' }]} />
      </NextIntlClientProvider>,
    );
    expect((screen.getByLabelText('916 · 22K') as HTMLInputElement).value).toBe('6,500');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save as version 4' })); });
    expect(addVersion).toHaveBeenCalledTimes(1);
    const fd = addVersion.mock.calls[0]![1] as FormData;
    expect(fd.get('expectedVersion')).toBe('3');
    expect(JSON.parse(String(fd.get('config'))).loanPerGramPaise).toEqual({ '916': '650000' });
  });
});
