// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';

const save = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ saveAppraisalSettingAction: save }));

import { BestFitRuleForm, MaxRateAgeForm } from './settings-forms';

beforeEach(() => { save.mockReset(); save.mockResolvedValue({ status: 'ok', message: 'Saved.' }); });
afterEach(cleanup);

const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">{ui}</NextIntlClientProvider>);
const unset = { version: 0, updatedBy: null, updatedAt: null };

describe('appraisal settings forms (required, no default)', () => {
  it('best-fit rule: nothing is preselected and saving without a choice is refused', async () => {
    wrap(<BestFitRuleForm value={null} meta={unset} safe="90%" />);
    expect(screen.getByText('Not chosen yet — appraisals show no recommendation.')).toBeTruthy();
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(3);
    expect(radios.some((r) => r.checked)).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByText('Choose how the recommended scheme is picked.')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('The lowest interest rate (yearly equivalent: a monthly rate × 12)'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    const fd = save.mock.calls[0]![1] as FormData;
    expect(fd.get('key')).toBe('appraisal.bestFitRule');
    expect(JSON.parse(String(fd.get('value')))).toBe('LOWEST_RATE');
    expect(fd.get('expectedVersion')).toBe('0');
  });

  it('best-fit rule: a saved rule is shown and checked', () => {
    wrap(<BestFitRuleForm value="HIGHEST_AMOUNT_WITHIN_SAFE_BAND" meta={{ version: 2, updatedBy: 'Meena', updatedAt: '2026-11-27T04:00:00.000Z' }} safe="90%" />);
    const r = screen.getByLabelText('The highest eligible amount among schemes whose LTV at their maximum amount stays below the safe band (90%)') as HTMLInputElement;
    expect(r.checked).toBe(true);
  });

  it('max rate age: empty while unset; only whole days 0–365 are sent', async () => {
    wrap(<MaxRateAgeForm value={null} meta={unset} />);
    expect(screen.getByText('Not set yet — loans cannot be booked until an MD sets it.')).toBeTruthy();
    const input = screen.getByLabelText('Most days old') as HTMLInputElement;
    expect(input.value).toBe('');
    for (const bad of ['', '1.5', '366', '-1', '1000']) {
      fireEvent.change(input, { target: { value: bad } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    }
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '0' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    const fd = save.mock.calls[0]![1] as FormData;
    expect(fd.get('key')).toBe('appraisal.maxRateAgeDays');
    expect(JSON.parse(String(fd.get('value')))).toBe(0);
    fireEvent.change(input, { target: { value: '365' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(JSON.parse(String((save.mock.calls[1]![1] as FormData).get('value')))).toBe(365);
  });
});
