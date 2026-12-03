// @vitest-environment jsdom
// Track E: the scheme editor's EMI section — a non-gold scheme starts with no EMI rule chosen, refuses to save until each
// is chosen, sends the engine's EMI config, and shows a sample schedule (figures are samples, not MMGC's rules).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { emiSchemeConfigSchema } from '@mmgc/domain';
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

/** The same rules as the db test fixture TEST_EMI_SCHEME_CONFIG (a sample). */
const EXPECTED = {
  schemaVersion: 3, kind: 'EMI', method: 'REDUCING', rateBps: 1800, rateBasis: 'REDUCING_PER_ANNUM', tenureMonths: { min: 6, max: 36 },
  emiDay: { kind: 'SAME_DAY_AS_DISBURSAL' }, firstEmi: { kind: 'ONE_MONTH_AFTER' }, brokenPeriodInterest: { kind: 'NONE' },
  rounding: { mode: 'RUPEE', tieBreak: 'HALF_EVEN', residualOn: 'LAST_INSTALMENT' },
  lateCharge: { kind: 'FIXED_PER_INSTALMENT', paise: '50000', graceDays: 3 }, bounceCharge: { kind: 'NONE' },
  foreclosure: { allowedAfterInstalments: 0, charge: { kind: 'PERCENT_OF_OUTSTANDING', bps: 200 }, interest: 'TO_FORECLOSURE_DATE' },
  allocationOrder: ['FEES', 'INTEREST', 'PRINCIPAL'], minAmountPaise: null, maxAmountPaise: '50000000',
};
const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">{ui}</NextIntlClientProvider>);
const group = (legend: string) => screen.getByRole('group', { name: legend });
const pick = (legend: string, option: string) => fireEvent.click(within(group(legend)).getByLabelText(option));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

describe('SchemeForm — EMI section (non-gold)', () => {
  it('a bike scheme: nothing preselected, an empty save names the missing rules; a full one sends the EMI config', async () => {
    wrap(<SchemeForm mode="create" concerns={[{ id: 'c1', code: 'GRC' }]} purities={[]} today="2026-01-15" />);
    fireEvent.change(screen.getByLabelText('Loan type'), { target: { value: 'BIKE' } });
    expect(screen.getByTestId('emi-scheme-section')).toBeTruthy();
    for (const r of screen.getAllByRole('radio')) expect((r as HTMLInputElement).checked).toBe(false);
    await submit('Create scheme');
    expect(create).not.toHaveBeenCalled();
    expect(within(group('EMI day')).getByRole('alert').textContent).toBe('Choose one');

    type('Code', 'BIKE-18'); type('Name', 'Bike 18%');
    type('Interest rate (%)', '18'); pick('The rate is', 'Per year');
    type('Shortest tenure (months)', '6'); type('Longest tenure (months)', '36'); type('Largest loan (₹)', '5,00,000');
    pick('EMI day', 'The loan’s day each month'.replace('’', "'"));
    pick('First EMI', 'One month after the loan'); pick('Interest before the first EMI month', 'Not charged');
    pick('Round amounts to', 'The nearest rupee'); pick('An exact half', 'Goes to the even number'); pick('The rounding difference goes on', 'The last EMI');
    pick('Late charge', 'A fixed amount per late EMI'); type('Late charge per late EMI (₹)', '500'); type('Grace days', '3');
    pick('Bounce charge', 'No bounce charge'); type('Allowed after this many EMIs are paid', '0');
    pick('Foreclosure charge', 'A percentage of what is still owed'); type('Foreclosure charge (% of the principal still to repay)', '2');
    pick('Interest charged when closing early', 'Up to the day it is closed');
    fireEvent.change(screen.getByLabelText('Paid 1st'), { target: { value: 'FEES' } });
    fireEvent.change(screen.getByLabelText('Paid 2nd'), { target: { value: 'INTEREST' } });
    fireEvent.change(screen.getByLabelText('Paid 3rd'), { target: { value: 'PRINCIPAL' } });
    // The sample: ₹1,00,000 for 12 months at 18% a year (1.5% a month), rupee rounding → EMI ₹9,168.
    expect(screen.getByText(/A loan of ₹1,00,000 for 12 months paid out today: EMI ₹9,168/)).toBeTruthy();
    await submit('Create scheme');
    expect(create).toHaveBeenCalledTimes(1);
    const fd = create.mock.calls[0]![1] as FormData;
    expect(fd.get('loanType')).toBe('BIKE');
    expect(JSON.parse(String(fd.get('config')))).toEqual(emiSchemeConfigSchema.parse(EXPECTED));
  });

  it('a non-gold version saved before EMI rules shows "set the EMI rules before lending"', () => {
    wrap(<SchemeForm mode="version" schemeId="s1" nextVersion={2} loanType="CAR" config={null} emi={null} emiNeeded concerns={[]} purities={[]} today="2026-01-15" />);
    expect(screen.getByText('Set the EMI rules before lending')).toBeTruthy();
  });
});
