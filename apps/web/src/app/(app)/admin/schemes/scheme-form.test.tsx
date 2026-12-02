// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { parseStoredSchemeConfig, type SchemeConfig } from '@mmgc/domain';
import { messages } from '@/i18n/messages';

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

const PURITIES = [{ ppt: 916, label: '916 · 22K' }, { ppt: 750, label: '750 · 18K' }];
const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">{ui}</NextIntlClientProvider>);
const describedBy = (el: HTMLElement) => (el.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent).join(' ');
const group = (legend: string) => screen.getByRole('group', { name: legend });
const pick = (legend: string, option: string) => fireEvent.click(within(group(legend)).getByLabelText(option));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Fills a complete 3%-a-month gold scheme (the sample numbers are not MMGC's rules). */
function fillAll() {
  type('Code', 'X'); type('Name', 'X');
  pick('The interest rate is', 'Per month');
  type('Interest rate (%)', '3');
  pick('Which days are charged', 'The loan day, not the closing day');
  pick('How a monthly rate becomes a daily charge', 'Monthly rate ÷ 30 for each day');
  pick('Count a part month as a full month?', 'No — charge only the days');
  type('Minimum days of interest on closing', '15');
  pick('When interest falls due', 'Every so many days');
  type('Every how many days', '30');
  pick('Tenure in', 'Days');
  type('Tenure length', '365');
  type('Grace days after a due date', '7');
  type('Penal rate (%)', '0');
  pick('Round amounts', 'To the paisa');
  pick('An exact half', 'Goes up');
  pick('Round', 'Each line of the breakdown');
  fireEvent.change(screen.getByLabelText('First'), { target: { value: 'INTEREST' } });
  fireEvent.change(screen.getByLabelText('Second'), { target: { value: 'PENAL' } });
  fireEvent.change(screen.getByLabelText('Third'), { target: { value: 'PRINCIPAL' } });
  type('Maximum loan-to-value (%)', '75');
  type('916 · 22K', '6,500');
}
const submit = (name: string | RegExp = 'Create scheme') => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

describe('SchemeForm (config v2)', () => {
  it('preselects no money choice, and saving an empty form names every missing rule without calling the server', async () => {
    wrap(<SchemeForm mode="create" concerns={[{ id: 'c1', code: 'GRC' }]} purities={PURITIES} today="2026-01-15" />);
    for (const r of screen.getAllByRole('radio')) expect((r as HTMLInputElement).checked).toBe(false);
    await submit();
    expect(create).not.toHaveBeenCalled();
    expect(describedBy(group('The interest rate is'))).toContain('Choose whether the rate is per month or per year.');
    expect(describedBy(group('Round amounts'))).toContain('Choose how amounts are rounded.');
    expect(describedBy(screen.getByLabelText('Minimum days of interest on closing'))).toContain('Enter the minimum days (0 for none).');
    expect(screen.getByText('Choose what a payment pays first, second and third.')).toBeTruthy();
    expect(describedBy(group('Which days are charged'))).toContain('Choose which days are charged.');
  });

  it('asks the part-month, first-month and day-rounding questions only where they apply', () => {
    wrap(<SchemeForm mode="create" concerns={[]} purities={PURITIES} today="2026-01-15" />);
    pick('The interest rate is', 'Per month');
    pick('How a monthly rate becomes a daily charge', 'Monthly rate ÷ 30 for each day');
    expect(screen.queryByRole('group', { name: 'When a part month counts as full' })).toBeNull();
    pick('Count a part month as a full month?', 'Yes — count it as a full month');
    expect(group('When a part month counts as full')).toBeTruthy();
    expect(group('How the part month is charged')).toBeTruthy();
    pick('How a monthly rate becomes a daily charge', 'Whole months, then the remaining days');
    expect(screen.queryByRole('group', { name: 'How the part month is charged' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'The first part month (loans not dated the 1st)' })).toBeNull();
    pick('When interest falls due', 'At each month end');
    expect(group('The first part month (loans not dated the 1st)')).toBeTruthy();
    pick('Round', "Each day's charge");
    pick('Round amounts', 'Up to the next rupee');
    expect(screen.getByText(/Rounding each day to a rupee distorts small loans/)).toBeTruthy();
  });

  it('shows the follow-up choices only where they apply (penal, tie-break, month counting)', () => {
    wrap(<SchemeForm mode="create" concerns={[]} purities={PURITIES} today="2026-01-15" />);
    expect(screen.queryByRole('group', { name: 'Penal is charged on' })).toBeNull();
    type('Penal rate (%)', '2');
    expect(group('Penal is charged on')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'An exact half' })).toBeNull();
    pick('Round amounts', 'To the nearest rupee');
    expect(group('An exact half')).toBeTruthy();
    pick('Round amounts', 'Up to the next rupee');
    expect(screen.queryByRole('group', { name: 'An exact half' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'What one month of a loan is' })).toBeNull();
    pick('Tenure in', 'Months');
    expect(group('What one month of a loan is')).toBeTruthy();
  });

  it('a complete form sends a v2 config and the sample shows ₹4,500 for ₹1,00,000 over 45 days', async () => {
    wrap(<SchemeForm mode="create" concerns={[{ id: 'c1', code: 'GRC' }]} purities={PURITIES} today="2026-01-15" />);
    expect(screen.getByText('Choose every rule above to see a sample.')).toBeTruthy();
    fillAll();
    // Due every 30 days, so the 45 days are two periods: 30 days (₹3,000) and 15 days (₹1,500).
    expect(screen.getByText('₹1,00,000 × 3% a month ÷ 30 × 30 days = ₹3,000')).toBeTruthy();
    expect(screen.getByText('₹1,00,000 × 3% a month ÷ 30 × 15 days = ₹1,500')).toBeTruthy();
    // Periods read "from … up to <last charged day>"; only the total is announced.
    expect(screen.getByText('Feb 14, 2026 up to Feb 28, 2026 · 15 days')).toBeTruthy();
    expect(screen.getByText('Sample total due: ₹1,04,500.00')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Try these rules' })).getByText('₹1,04,500.00')).toBeTruthy();
    await submit();
    expect(create).toHaveBeenCalledTimes(1);
    const cfg = JSON.parse(String((create.mock.calls[0]![1] as FormData).get('config')));
    expect(cfg).toMatchObject({
      schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 300, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30', minimumDays: 15, graceDays: 7, penalRateBps: 0,
      penalBasis: null, interestDueCycle: { kind: 'DAYS', days: 30 }, roundingMode: 'PAISA', roundingTieBreak: 'HALF_UP',
      roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'], loanPerGramPaise: { '916': '650000' },
      tenure: { unit: 'DAYS', count: 365 }, maxLtvBps: 7500,
    });
  });

  it('the sample applies the minimum days on closing', () => {
    wrap(<SchemeForm mode="create" concerns={[]} purities={PURITIES} today="2026-01-15" />);
    fillAll();
    type('Number of days', '10');
    fireEvent.click(screen.getByLabelText('The loan is closed on the last day (applies the minimum days)'));
    expect(screen.getByText(/^Minimum 15 days of interest on closing/)).toBeTruthy();
  });

  it('puts server errors next to their field and keeps the rest in the alert', async () => {
    create.mockResolvedValue({
      status: 'error', message: 'Please correct the highlighted fields.',
      fieldErrors: { 'loanPerGramPaise.916': 'Rate is too low', 'tenure.count': 'Tenure is too long', _: 'Something general' },
    });
    wrap(<SchemeForm mode="create" concerns={[{ id: 'c1', code: 'GRC' }]} purities={PURITIES} today="2026-01-15" />);
    fillAll();
    await submit();
    expect(describedBy(screen.getByLabelText('916 · 22K'))).toContain('Rate is too low');
    expect(describedBy(screen.getByLabelText('Tenure length'))).toContain('Tenure is too long');
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain('Something general');
  });

  it('a v1 version shows the upgrade banner and leaves the assumed rules empty; a new version sends the version it was based on', async () => {
    const v1: SchemeConfig = {
      interestMethod: 'MONTHLY', rateBps: 300, monthCounting: 'DAYS_30', partMonth: 'PRO_RATA', minimumDays: 15, graceDays: 7,
      penalRateBps: 0, penalBasis: 'OVERDUE_INTEREST', rounding: 'RUPEE', tenureMonths: 12, maxLtvBps: 7500,
      loanPerGramPaise: { '916': '650000' }, emiMethod: null,
    };
    wrap(<SchemeForm mode="version" schemeId="s1" nextVersion={4} loanType="GOLD" config={parseStoredSchemeConfig(v1)} concerns={[]} purities={PURITIES} today="2026-01-15" />);
    expect(screen.getByText('Upgrade needed: choose these rules')).toBeTruthy();
    for (const f of ['Which days are charged', 'What one month of a loan is', 'When interest falls due', 'An exact half', 'Round']) expect(screen.getAllByText(f).length).toBeGreaterThan(0);
    expect((screen.getByLabelText('916 · 22K') as HTMLInputElement).value).toBe('6500');
    expect((within(group('How a monthly rate becomes a daily charge')).getByLabelText('Monthly rate ÷ 30 for each day') as HTMLInputElement).checked).toBe(true);
    expect((within(group('Round')).getByLabelText('Each line of the breakdown') as HTMLInputElement).checked).toBe(false);
    await submit('Save as version 4');
    expect(addVersion).not.toHaveBeenCalled();
    pick('Which days are charged', 'The loan day, not the closing day');
    pick('When interest falls due', 'On the loan day each month');
    pick('What one month of a loan is', 'Calendar months from the loan date');
    pick('An exact half', 'Goes up');
    pick('Round', 'Each line of the breakdown');
    fireEvent.change(screen.getByLabelText('First'), { target: { value: 'INTEREST' } });
    fireEvent.change(screen.getByLabelText('Second'), { target: { value: 'PENAL' } });
    fireEvent.change(screen.getByLabelText('Third'), { target: { value: 'PRINCIPAL' } });
    await submit('Save as version 4');
    expect(addVersion).toHaveBeenCalledTimes(1);
    const fd = addVersion.mock.calls[0]![1] as FormData;
    expect(fd.get('expectedVersion')).toBe('3');
    expect(JSON.parse(String(fd.get('config')))).toMatchObject({
      schemaVersion: 2, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthCounting: 'CALENDAR_FROM_LOAN_DATE', interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' },
    });
  });

  it('money review I-2: a version saved before partMonthAfterByDays existed lists it as missing; nothing is preselected', async () => {
    const saved = {
      schemaVersion: 2, interestBasis: 'MONTHLY_RATE', rateBps: 300, dayCount: 'LOAN_DAY_CHARGED_ASOF_NOT', monthlyToDaily: 'DIV_30', annualToDaily: null,
      minimumDays: 15, graceDays: 7, penalRateBps: 0, penalBasis: null, penalStart: null, penalFrom: null, partMonthAsFull: { thresholdDays: 15 },
      partMonthCharge: 'ONE_MONTH_AT_MONTHLY_RATE', partMonthAppliesOn: 'ANY_SETTLEMENT', monthCounting: 'CALENDAR_FROM_LOAN_DATE',
      interestDueCycle: { kind: 'MONTHLY_ON_LOAN_DAY' }, firstStubCycle: null, roundingMode: 'PAISA', roundingTieBreak: 'HALF_UP',
      roundingApplies: 'PER_BREAKDOWN_LINE', allocationOrder: ['INTEREST', 'PENAL', 'PRINCIPAL'], loanPerGramPaise: { '916': '650000' }, maxLtvBps: 7500,
      tenure: { unit: 'MONTHS', count: 12 }, minAmountPaise: null, maxAmountPaise: null, emiMethod: null,
    };
    wrap(<SchemeForm mode="version" schemeId="s1" nextVersion={2} loanType="GOLD" config={parseStoredSchemeConfig(saved)} concerns={[]} purities={PURITIES} today="2026-01-15" />);
    expect(screen.getByText('A rule is missing: choose it')).toBeTruthy();
    const legend = 'After some days of the month were already charged by day';
    for (const option of ['The month still costs exactly one month', 'Days already charged, plus the rest at the monthly rate by day']) {
      expect((within(group(legend)).getByLabelText(option) as HTMLInputElement).checked).toBe(false);
    }
    await submit('Save as version 2');
    expect(addVersion).not.toHaveBeenCalled();
    pick(legend, 'The month still costs exactly one month');
    await submit('Save as version 2');
    expect(addVersion).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String((addVersion.mock.calls[0]![1] as FormData).get('config')))).toMatchObject({ partMonthAfterByDays: 'MONTH_COSTS_ONE_MONTH' });
  });

  it('an unreadable saved version shows why and starts the form empty', () => {
    wrap(<SchemeForm mode="version" schemeId="s1" nextVersion={2} loanType="GOLD" config={null} configError="Scheme settings version 3 is not supported." concerns={[]} purities={PURITIES} today="2026-01-15" />);
    expect(screen.getByText("This scheme's saved settings could not be read")).toBeTruthy();
    expect(screen.getByText(/Scheme settings version 3 is not supported\. Choose every rule below/)).toBeTruthy();
    for (const r of screen.getAllByRole('radio')) expect((r as HTMLInputElement).checked).toBe(false);
  });
});
