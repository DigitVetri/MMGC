// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { FakeAiProvider } from '@mmgc/ai';
import { messages } from '@/i18n/messages';
import type { DocView } from './types';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const fake = new FakeAiProvider({
  documents: { PAN_CARD: { name: { value: 'KUMAR SELVAM', confidence: 0.97 }, pan: { value: 'ABCPE1234F', confidence: 0.62 } } },
});
const readWithAiAction = vi.hoisted(() => vi.fn());
const confirmFieldsAction = vi.hoisted(() => vi.fn(async () => ({ status: 'ok' as const, message: 'Details saved.' })));
vi.mock('./actions', () => ({ readWithAiAction, confirmFieldsAction, verifyDocumentAction: vi.fn() }));

import { DocumentsList } from './documents-list';

afterEach(() => { cleanup(); readWithAiAction.mockReset(); confirmFieldsAction.mockClear(); });

const pan: DocView = {
  id: 'd1', type: 'PAN', category: 'IDENTITY', version: 1, mime: 'application/pdf', sizeBytes: 10, originalName: null, source: 'MANUAL',
  extracted: null, confidence: null, fieldsConfirmed: false, verificationStatus: 'PENDING', verifiedByName: null, verifiedAt: null,
  rejectionReason: null, expiryDate: null, uploadedByName: 'Arun', uploadedById: 'u1', uploadedAt: '2026-11-28T05:00:00.000Z', supersededAt: null,
  viewUrl: '/api/documents/d1/file?t=x', downloadUrl: '/api/documents/d1/file?t=x&download=1', fieldNames: ['name', 'fatherName', 'dob', 'pan'],
  aiReadable: true,
};

const PERMS = { upload: true, verify: false, auditPack: false, idNumbers: true };
const show = (aiOn: boolean, opts: { doc?: DocView; perms?: Partial<typeof PERMS>; staff?: string; qrVerified?: boolean } = {}) => render(
  <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">
    <DocumentsList
      customerId="c1" current={[opts.doc ?? pan]} history={[]} perms={{ ...PERMS, ...opts.perms }} aiOn={aiOn} today="2026-11-28"
      currentStaffId={opts.staff ?? 'u2'} aadhaarQrVerified={opts.qrVerified ?? false}
    />
  </NextIntlClientProvider>,
);
const open = (name = /Details of PAN card/) => fireEvent.click(screen.getByRole('button', { name }));

describe('AI document reader in the documents list', () => {
  it('shows each AI-read field with its confidence, highlights low ones, and sends what the person confirms', async () => {
    const { fields } = await fake.extractDocument({ purpose: 'DOCUMENT_UPLOAD', schemaName: 'PAN_CARD', images: [] });
    readWithAiAction.mockResolvedValue({ status: 'ok', message: 'Check every field.', data: { documentId: 'd1', fields, readAt: 1 } });
    const { container } = show(true);
    fireEvent.click(screen.getByRole('button', { name: /Details of PAN card/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Read with AI' })); });
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('KUMAR SELVAM');
    expect(screen.getByText(/AI is 97% sure/)).toBeTruthy();
    expect(screen.getByText(/AI is only 62% sure — check this carefully/)).toBeTruthy();
    expect(screen.getAllByText('AI could not read this')).toHaveLength(2);
    const low = [...container.querySelectorAll('[data-low-confidence]')].map((e) => e.querySelector('input')!.name);
    expect(low).toEqual(['f-fatherName', 'f-dob', 'f-pan']);
    fireEvent.change(screen.getByLabelText('PAN'), { target: { value: 'ABCPE1234G' } });
    // M-4: every highlighted field needs an explicit "I checked this" tick first.
    await act(async () => { fireEvent.submit(screen.getByRole('button', { name: 'Confirm details' }).closest('form')!); });
    expect(confirmFieldsAction).not.toHaveBeenCalled();
    expect(screen.getByText(/Tick "I checked this" for every highlighted field/)).toBeTruthy();
    for (const box of screen.getAllByLabelText('I checked this against the document')) fireEvent.click(box);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm details' })); });
    const fd = (confirmFieldsAction.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect(JSON.parse(String(fd.get('fields')))).toEqual({ name: 'KUMAR SELVAM', fatherName: '', dob: '', pan: 'ABCPE1234G' });
    expect(fd.get('documentId')).toBe('d1');
    expect(fd.get('checked-pan')).toBeNull();
  });

  it('shows stored AI confidences only while the details are not confirmed (M-3)', () => {
    const stored = { ...pan, source: 'AI' as const, confidence: { name: 0.5 }, extracted: { name: 'K' } };
    const { unmount } = show(true, { doc: stored });
    open();
    expect(screen.getByText(/AI is only 50% sure/)).toBeTruthy();
    unmount();
    show(true, { doc: { ...stored, fieldsConfirmed: true } });
    open();
    expect(screen.queryByText(/% sure/)).toBeNull();
  });

  it('without customers.edit the PAN shows only the masked value with a plain message', () => {
    show(false, { doc: { ...pan, extracted: { pan: 'XXXXXX234F' } }, perms: { idNumbers: false } });
    open();
    const input = screen.getByLabelText('PAN') as HTMLInputElement;
    expect(input.value).toBe('XXXXXX234F');
    expect(input.readOnly).toBe(true);
    expect(screen.getByText(/Front desk or Compliance confirms ID numbers\./)).toBeTruthy();
  });

  it('the uploader does not get the verify form for their own upload (M-15)', () => {
    const { unmount } = show(false, { perms: { verify: true }, staff: 'u1' });
    open();
    expect(screen.queryByRole('button', { name: 'Mark verified' })).toBeNull();
    unmount();
    show(false, { perms: { verify: true }, staff: 'u2' });
    open();
    expect(screen.getByRole('button', { name: 'Mark verified' })).toBeTruthy();
  });

  it('a printed Aadhaar needs the "QR could not be read" tick, and is never offered to AI after a QR scan (I-2)', async () => {
    const aadhaar: DocView = { ...pan, id: 'd2', type: 'AADHAAR', fieldNames: ['name', 'dob'] };
    readWithAiAction.mockResolvedValue({ status: 'ok', message: 'ok', data: { documentId: 'd2', fields: {}, readAt: 1 } });
    const { unmount } = show(true, { doc: aadhaar });
    open(/Details of Aadhaar/);
    const tick = screen.getByLabelText(/The QR code on this Aadhaar could not be read/) as HTMLInputElement;
    expect(tick.required).toBe(true);
    fireEvent.click(tick);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Read with AI' })); });
    expect(((readWithAiAction.mock.calls[0] as unknown as [unknown, FormData])[1]).get('qrUnreadable')).toBe('on');
    unmount();
    show(true, { doc: aadhaar, qrVerified: true });
    open(/Details of Aadhaar/);
    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    expect(screen.getByText(/read from its QR code/)).toBeTruthy();
  });

  it('without AI, offers manual entry only', () => {
    show(false);
    open();
    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    expect(screen.getByText('AI reading is switched off. Type the details from the document.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm details' })).toBeTruthy();
  });
});
