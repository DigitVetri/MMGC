// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { messages } from '@/i18n/messages';

const verifyAadhaarQrAction = vi.hoisted(() => vi.fn());
const clearImportedUncheckedAction = vi.hoisted(() => vi.fn());
const confirmAadhaarQrAction = vi.hoisted(() => vi.fn());
const closeAadhaarQrReviewAction = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ verifyAadhaarQrAction, clearImportedUncheckedAction, confirmAadhaarQrAction, closeAadhaarQrReviewAction }));
vi.mock('@/components/aadhaar/aadhaar-qr-scanner', () => ({
  AadhaarQrScanner: ({ onResult }: { onResult: (r: unknown) => void }) => (
    <button type="button" onClick={() => onResult({ ok: true, qrText: '12345678901234567890' })}>fake scan</button>
  ),
}));

import { ClearImportedUnchecked, CloseAadhaarQrReview, VerifyAadhaarQr } from './identity-checks';

afterEach(() => {
  cleanup();
  for (const f of [verifyAadhaarQrAction, clearImportedUncheckedAction, confirmAadhaarQrAction, closeAadhaarQrReviewAction]) f.mockReset();
});
const wrap = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">{ui}</NextIntlClientProvider>);

describe('Verify with Aadhaar QR (I7)', () => {
  it('sends the scanned QR text for this customer and says what did not match', async () => {
    verifyAadhaarQrAction.mockResolvedValueOnce({ status: 'ok', data: { status: 'MISMATCH', mismatches: ['NAME', 'DOB'] } });
    wrap(<VerifyAadhaarQr customerId="c1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Verify with Aadhaar QR' }));
    fireEvent.click(screen.getByRole('button', { name: 'fake scan' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify' })); });
    const fd = (verifyAadhaarQrAction.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect(fd.get('customerId')).toBe('c1');
    expect(fd.get('qrText')).toBe('12345678901234567890');
    expect(screen.getByText(/does not match this record \(name, date of birth\)/)).toBeTruthy();
  });
  it('confirms a verified Aadhaar and the stored photo', async () => {
    verifyAadhaarQrAction.mockResolvedValueOnce({ status: 'ok', data: { status: 'VERIFIED', photoStored: true } });
    wrap(<VerifyAadhaarQr customerId="c1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Verify with Aadhaar QR' }));
    fireEvent.click(screen.getByRole('button', { name: 'fake scan' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify' })); });
    expect(screen.getByText(/photo from the QR is now the customer's photo/)).toBeTruthy();
  });
});

describe('A QR that matches by name only, or a possible duplicate (N1)', () => {
  const scanAndVerify = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Verify with Aadhaar QR' }));
    fireEvent.click(screen.getByRole('button', { name: 'fake scan' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Verify' })); });
  };
  it('the front desk is told Compliance must confirm; there is no confirm control for them', async () => {
    verifyAadhaarQrAction.mockResolvedValueOnce({ status: 'ok', data: { status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' } });
    wrap(<VerifyAadhaarQr customerId="c1" canConfirm={false} />);
    await scanAndVerify();
    expect(screen.getByText(/matches this customer by name only/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm identity' })).toBeNull();
  });
  it('a possible duplicate does not name anyone to the front desk', async () => {
    verifyAadhaarQrAction.mockResolvedValueOnce({ status: 'ok', data: { status: 'NEEDS_REVIEW', reason: 'POSSIBLE_DUPLICATE' } });
    wrap(<VerifyAadhaarQr customerId="c1" canConfirm={false} />);
    await scanAndVerify();
    expect(screen.getByText(/match another customer/)).toBeTruthy();
  });
  it('Compliance confirms the same QR with a reason', async () => {
    verifyAadhaarQrAction.mockResolvedValueOnce({ status: 'ok', data: { status: 'NEEDS_REVIEW', reason: 'NAME_ONLY' } });
    confirmAadhaarQrAction.mockResolvedValueOnce({ status: 'ok', data: { status: 'VERIFIED', photoStored: false } });
    wrap(<VerifyAadhaarQr customerId="c1" canConfirm />);
    await scanAndVerify();
    const reason = screen.getByLabelText('What did you check?') as HTMLTextAreaElement;
    expect(reason.required).toBe(true);
    expect(reason.minLength).toBe(5);
    fireEvent.change(reason, { target: { value: 'Voter ID and old loan papers' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm identity' })); });
    const fd = (confirmAadhaarQrAction.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect([fd.get('customerId'), fd.get('qrText'), fd.get('reason')]).toEqual(['c1', '12345678901234567890', 'Voter ID and old loan papers']);
    expect(screen.getByText('Aadhaar verified from its QR code.')).toBeTruthy();
  });
});

describe('Close a QR check after review (m11, Compliance)', () => {
  it('lists the open checks and closes them with a reason', async () => {
    closeAadhaarQrReviewAction.mockResolvedValueOnce({ status: 'ok', message: 'The QR check is closed.' });
    wrap(<CloseAadhaarQrReview customerId="c4" open={['customers.aadhaarQrMismatch']} />);
    expect(screen.getByText(/does not match the record/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close the QR check' }));
    const reason = screen.getByLabelText('What did you check?') as HTMLTextAreaElement;
    expect(reason.required).toBe(true);
    fireEvent.change(reason, { target: { value: 'Branch scanned the wrong card' } });
    await act(async () => { fireEvent.submit(reason.closest('form')!); });
    const fd = (closeAadhaarQrReviewAction.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect([fd.get('customerId'), fd.get('reason')]).toEqual(['c4', 'Branch scanned the wrong card']);
    expect(screen.getByText('The QR check is closed.')).toBeTruthy();
  });
  it('renders nothing when no check is open', () => {
    const { container } = wrap(<CloseAadhaarQrReview customerId="c4" open={[]} />);
    expect(container.textContent).toBe('');
  });
});

describe('Mark as checked (I7, Compliance)', () => {
  it('an imported customer already checked shows that instead of the button', () => {
    wrap(<ClearImportedUnchecked customerId="c9" flagged={false} />);
    expect(screen.queryByRole('button', { name: 'Mark as checked' })).toBeNull();
    expect(screen.getByText('Checked by Compliance after import.')).toBeTruthy();
  });
  it('needs what was checked and sends it', async () => {
    clearImportedUncheckedAction.mockResolvedValueOnce({ status: 'ok', message: 'Marked as checked.' });
    wrap(<ClearImportedUnchecked customerId="c9" flagged />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark as checked' }));
    const reason = screen.getByLabelText('What did you check?') as HTMLTextAreaElement;
    expect(reason.required).toBe(true);
    fireEvent.change(reason, { target: { value: 'Old ledger and ID copies' } });
    await act(async () => { fireEvent.submit(reason.closest('form')!); });
    const fd = (clearImportedUncheckedAction.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect(fd.get('reason')).toBe('Old ledger and ID copies');
    expect(fd.get('customerId')).toBe('c9');
    expect(screen.getByText('Marked as checked.')).toBeTruthy();
  });
});
