// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';

type Fd = FormData;
const details = vi.hoisted(() => vi.fn<(p: unknown, fd: Fd) => Promise<unknown>>());
const phone = vi.hoisted(() => vi.fn<(p: unknown, fd: Fd) => Promise<unknown>>());
vi.mock('./actions', () => ({ updateCustomerDetailsAction: details, saveCustomerPhoneAction: phone }));

import { CustomerDetailsEditor, PhonesEditor } from './edit-forms';

afterEach(() => { cleanup(); details.mockReset(); phone.mockReset(); });

const CUSTOMER = {
  id: 'c1', version: 4, fullName: 'Kumar Ramasamy', nickname: null, careOf: 'S/O Ramasamy', dob: '1980-05-17', gender: 'MALE' as const,
  address: '12 Gandhi St', pincode: '641001', preferredLanguage: 'ta' as const, aadhaarQrStatus: 'VERIFIED' as const,
};
const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={messages}>{ui}</NextIntlClientProvider>);
const DUPS = { status: 'ok', data: { duplicates: [{ customerId: 'd1', cid: 'CID0042', initials: 'K. R.', reasons: ['SIMILAR_NAME_DOB'] }] } };

describe('CustomerDetailsEditor', () => {
  it('saves with the loaded version; possible duplicates need "a different person" and a reason, then go with every candidate', async () => {
    details.mockResolvedValueOnce(DUPS).mockResolvedValueOnce({ status: 'ok', data: {}, message: 'Saved.' });
    wrap(<CustomerDetailsEditor customer={CUSTOMER} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Kumar R' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(details).toHaveBeenCalledTimes(1));
    const first = details.mock.calls[0]![1];
    expect(Object.fromEntries(['customerId', 'version', 'fullName'].map((k) => [k, first.get(k)]))).toEqual({ customerId: 'c1', version: '4', fullName: 'Kumar R' });
    expect(first.get('overrideConfirmed')).toBeNull();
    expect(await screen.findByText(/CID0042/)).toBeTruthy();
    expect(screen.getByText('Similar name, same date of birth')).toBeTruthy();
    expect(screen.getByText(/saves them as .Aadhaar not verified./i)).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'This is a different person' }));
    fireEvent.change(screen.getByLabelText('Why is this a different person?'), { target: { value: 'Cousin, same name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(details).toHaveBeenCalledTimes(2));
    const second = details.mock.calls[1]![1];
    expect(second.get('overrideConfirmed')).toBe('on');
    expect(second.get('overrideReason')).toBe('Cousin, same name');
    expect(JSON.parse(String(second.get('candidateIds')))).toEqual(['d1']);
    expect(await screen.findByText('Saved.')).toBeTruthy();
  });
});

describe('PhonesEditor', () => {
  it('adds a number with the customer version; the primary number keeps its primary mark when edited', async () => {
    phone.mockResolvedValue({ status: 'ok', data: {}, message: 'Saved.' });
    wrap(<PhonesEditor customerId="c1" version={4} phones={[{ id: 'p1', phone: '9876543210', label: null, isPrimary: true, whatsapp: true }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit 9876543210' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save number' }));
    await waitFor(() => expect(phone).toHaveBeenCalledTimes(1));
    const edit = phone.mock.calls[0]![1];
    expect([edit.get('phoneId'), edit.get('version'), edit.get('isPrimary'), edit.get('whatsapp')]).toEqual(['p1', '4', 'on', 'on']);
    fireEvent.click(screen.getByRole('button', { name: 'Add a number' }));
    fireEvent.change(screen.getByLabelText('New mobile number'), { target: { value: '9123456780' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add number' }));
    await waitFor(() => expect(phone).toHaveBeenCalledTimes(2));
    const add = phone.mock.calls[1]![1];
    expect([add.get('phoneId'), add.get('phone'), add.get('customerId')]).toEqual(['', '9123456780', 'c1']);
  });
});
