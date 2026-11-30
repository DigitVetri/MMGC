// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';

const update = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ updateSettingAction: update }));

import {
  CompanyForm, CustomerLimitsForm, DefaultLanguageForm, FlaggedLoanPolicyForm, ImportRetentionForm, TemplatesForm, UploaderMayVerifyForm,
} from './settings-forms';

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

describe('Stage 2 settings (decisions 30 Nov)', () => {
  const META = { version: 0, updatedBy: null, updatedAt: null };
  const sent = () => {
    const fd = update.mock.calls.at(-1)![1] as FormData;
    return { key: fd.get('key'), value: JSON.parse(String(fd.get('value'))) };
  };

  it('limits: four whole numbers with help text', async () => {
    wrap(<CustomerLimitsForm value={{ revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 }} meta={META} />);
    expect(screen.getByText(/Each Compliance officer, each day/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Reveals per Compliance officer per day'), { target: { value: '25' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(sent()).toEqual({ key: 'customers.limits', value: { revealsPerDay: 25, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 } });
    fireEvent.change(screen.getByLabelText('AI document reads per person per hour'), { target: { value: '2.5' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(screen.getByText(/must be a whole number/)).toBeTruthy();
  });

  it('the flagged-customer loan policy shows that no choice is made yet, and offers only Block or Warn', async () => {
    wrap(<FlaggedLoanPolicyForm value={null} meta={META} />);
    expect(screen.getByText(/Not chosen yet/)).toBeTruthy();
    const block = screen.getByLabelText(/^Block/) as HTMLInputElement;
    expect(block.checked).toBe(false);
    expect((screen.getByLabelText(/^Warn/) as HTMLInputElement).checked).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByText('Choose Block or Warn.')).toBeTruthy();
    fireEvent.click(block);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(sent()).toEqual({ key: 'customers.flaggedLoanPolicy', value: 'BLOCK' });
  });

  it('uploader self-verify: not chosen means the two-person rule; yes or no can be saved', async () => {
    wrap(<UploaderMayVerifyForm value={null} meta={META} />);
    expect(screen.getByText(/two-person rule applies/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/^Yes/));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(sent()).toEqual({ key: 'documents.uploaderMayVerify', value: true });
  });

  it('default language and import row retention', async () => {
    wrap(<><DefaultLanguageForm value="ta" meta={META} /><ImportRetentionForm value={90} meta={META} /></>);
    fireEvent.change(screen.getByLabelText('Language for new customers'), { target: { value: 'en' } });
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]!); });
    expect(sent()).toEqual({ key: 'customers.defaultLanguage', value: 'en' });
    fireEvent.change(screen.getByLabelText('Keep imported row details for (days)'), { target: { value: '30' } });
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[1]!); });
    expect(sent()).toEqual({ key: 'imports.rowDataRetentionDays', value: 30 });
  });
});
