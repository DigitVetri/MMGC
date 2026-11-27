// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messages from '../../../../../messages/en.json';

const create = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('./actions', () => ({ createSchemeAction: create, addSchemeVersionAction: vi.fn(), setSchemeActiveAction: vi.fn() }));

import { SchemeForm } from './scheme-form';

beforeEach(() => { create.mockReset(); create.mockResolvedValue({ status: 'ok', message: '' }); });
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
      fieldErrors: { 'ratePerGramPaise.916': 'Rate is too low', tenureMonths: 'Tenure is too long', penalBasis: 'Pick a basis', _: 'Something general' },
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
});
