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
const revealDocumentAction = vi.hoisted(() => vi.fn());
vi.mock('./actions', () => ({ readWithAiAction, confirmFieldsAction, revealDocumentAction, verifyDocumentAction: vi.fn() }));

import { DocumentsList } from './documents-list';

afterEach(() => { cleanup(); readWithAiAction.mockReset(); confirmFieldsAction.mockClear(); revealDocumentAction.mockReset(); vi.useRealTimers(); });

const pan: DocView = {
  id: 'd1', type: 'PAN', category: 'IDENTITY', version: 1, mime: 'application/pdf', sizeBytes: 10, originalName: null, source: 'MANUAL',
  extracted: null, confidence: null, fieldsConfirmed: false, verificationStatus: 'PENDING', verifiedByName: null, verifiedAt: null,
  rejectionReason: null, expiryDate: null, uploadedByName: 'Arun', uploadedById: 'u1', uploadedAt: '2026-11-28T05:00:00.000Z', supersededAt: null,
  viewUrl: '/api/documents/d1/file?t=x', downloadUrl: '/api/documents/d1/file?t=x&download=1', fieldNames: ['name', 'fatherName', 'dob', 'pan'],
  aiReadable: true, restricted: true,
};

const PERMS = { upload: true, verify: false, auditPack: false, idNumbers: true, revealIds: false, selfVerify: false };
const show = (aiOn: boolean, opts: { doc?: DocView; history?: DocView[]; perms?: Partial<typeof PERMS>; staff?: string; qrVerified?: boolean } = {}) => render(
  <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">
    <DocumentsList
      customerId="c1" current={[opts.doc ?? pan]} history={opts.history ?? []} perms={{ ...PERMS, ...opts.perms }} aiOn={aiOn} today="2026-11-28"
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

  it('D1: a verifier opens a pending ID image from the verify form without typing a reason (not counted toward the limit)', async () => {
    const imagePan = { ...pan, mime: 'image/jpeg' };
    revealDocumentAction.mockResolvedValue({ status: 'ok', data: { documentId: 'd1', until: Date.now() + 600_000 } });
    show(false, { doc: imagePan, perms: { verify: true, revealIds: true }, staff: 'u2' });
    open();
    const button = screen.getByRole('button', { name: 'Open to verify' });
    expect(screen.getByText(/does not count toward your daily limit/)).toBeTruthy();
    await act(async () => { fireEvent.click(button); });
    const fd = (revealDocumentAction.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect([fd.get('documentId'), fd.get('purpose'), fd.get('reason')]).toEqual(['d1', 'VERIFY', null]);
    expect(screen.getByRole('link', { name: /View PAN card/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open to verify' })).toBeNull();
  });

  it('D1: no "Open to verify" once the document is no longer pending', () => {
    show(false, { doc: { ...pan, verificationStatus: 'VERIFIED' }, perms: { verify: true, revealIds: true }, staff: 'u2' });
    open();
    expect(screen.queryByRole('button', { name: 'Open to verify' })).toBeNull();
  });

  it('the uploader gets the verify form for their own upload only when the MD allows it (decision 30 Nov)', () => {
    show(false, { perms: { verify: true, selfVerify: true }, staff: 'u1' });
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

  it('N2: a document whose details are confirmed is not offered to AI again (that would show the stored number in full)', () => {
    show(true, { doc: { ...pan, fieldsConfirmed: true, extracted: { pan: 'XXXXXX234F' } } });
    open();
    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    expect(screen.getByText(/already confirmed.*Compliance can reveal/)).toBeTruthy();
  });

  it('without AI, offers manual entry only', () => {
    show(false);
    open();
    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    expect(screen.getByText('AI reading is switched off. Type the details from the document.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm details' })).toBeTruthy();
  });
});

describe('ID images are Compliance-only (C1)', () => {
  const photo: DocView = { ...pan, id: 'p1', type: 'PHOTO', mime: 'image/jpeg', restricted: false, fieldNames: [], aiReadable: false,
    viewUrl: '/api/documents/p1/file?t=x&inline=1', downloadUrl: '/api/documents/p1/file?t=x&download=1' };
  const restrictedFor = (doc: DocView): DocView => ({ ...doc, viewUrl: null, downloadUrl: null });

  it('everyone else sees a "Restricted — Compliance only" tile: no preview, no view or download link', () => {
    const imagePan = restrictedFor({ ...pan, mime: 'image/jpeg' });
    const old = restrictedFor({ ...imagePan, id: 'd0', version: 0, supersededAt: '2026-11-27T05:00:00.000Z' });
    const { container } = show(false, { doc: imagePan, history: [old] });
    expect(screen.getByText('Restricted — Compliance only')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /View PAN card/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Download PAN card/ })).toBeNull();
    open();
    expect(container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Earlier versions/ }));
    expect(container.querySelector('a[href*="/api/documents/"]')).toBeNull();
    expect(screen.getAllByText('Restricted — Compliance only').length).toBeGreaterThan(1);
  });

  it('a face photo is not restricted', () => {
    const { container } = show(false, { doc: photo });
    expect(screen.queryByText('Restricted — Compliance only')).toBeNull();
    expect(screen.getByRole('link', { name: /View Photo/ })).toBeTruthy();
    open(/Details of Photo/);
    expect(container.querySelector('img')).toBeTruthy();
  });

  it('Compliance opens it with a typed reason; the links and preview show only after the reveal, and Hide removes them', async () => {
    const imagePan = { ...pan, mime: 'image/jpeg' };
    revealDocumentAction.mockResolvedValue({ status: 'ok', data: { documentId: 'd1', until: Date.now() + 600_000 } });
    const { container } = show(false, { doc: imagePan, perms: { revealIds: true } });
    expect(screen.queryByRole('link', { name: /View PAN card/ })).toBeNull();
    // m9 (WCAG 2.5.3 label in name): the accessible name starts with the visible text.
    const showButton = screen.getByRole('button', { name: 'Show document: PAN card' });
    expect(showButton.getAttribute('aria-label')!.startsWith(showButton.textContent!)).toBe(true);
    fireEvent.click(showButton);
    const reason = screen.getByLabelText(/Why do you need to see it/) as HTMLTextAreaElement;
    expect(reason.required).toBe(true);
    expect(reason.minLength).toBe(5);
    fireEvent.change(reason, { target: { value: 'Verifying the PAN copy' } });
    await act(async () => { fireEvent.submit(reason.closest('form')!); });
    const fd = (revealDocumentAction.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect(fd.get('documentId')).toBe('d1');
    expect(fd.get('reason')).toBe('Verifying the PAN copy');
    expect(screen.getByRole('link', { name: /View PAN card/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Download PAN card/ })).toBeTruthy();
    open();
    expect(container.querySelector('img')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByRole('link', { name: /View PAN card/ })).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('the reveal ends on its own when its time is up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    revealDocumentAction.mockResolvedValue({ status: 'ok', data: { documentId: 'd1', until: Date.now() + 1000 } });
    show(false, { perms: { revealIds: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Show document: PAN card' }));
    fireEvent.change(screen.getByLabelText(/Why do you need to see it/), { target: { value: 'Verifying the PAN copy' } });
    await act(async () => { fireEvent.submit(screen.getByLabelText(/Why do you need to see it/).closest('form')!); });
    expect(screen.getByRole('link', { name: /View PAN card/ })).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(screen.queryByRole('link', { name: /View PAN card/ })).toBeNull();
  });

  it('the AI reader is offered only to staff who may store ID numbers', () => {
    show(true, { perms: { idNumbers: false } });
    open();
    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    expect(screen.getByText(/Front desk or Compliance reads documents with AI/)).toBeTruthy();
  });
});

describe('a PAN or account number already on file for another customer (I2)', () => {
  it('lists the possible matches and sends the "different person" confirmation with its reason', async () => {
    confirmFieldsAction.mockResolvedValueOnce({
      status: 'ok', data: { duplicates: [{ customerId: 'other-1', cid: 'CID0042', initials: 'R. K.', reasons: ['SAME_PAN'] }] },
    } as never);
    show(false, { doc: { ...pan, extracted: { name: 'KUMAR', pan: null } } });
    open();
    fireEvent.change(screen.getByLabelText('PAN'), { target: { value: 'ABCPE1234F' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm details' })); });
    expect(screen.getByText('CID0042')).toBeTruthy();
    expect(screen.getByText('Same PAN')).toBeTruthy();
    expect(screen.queryByText('Details saved.')).toBeNull();
    fireEvent.click(screen.getByLabelText('This is a different person'));
    fireEvent.change(screen.getByLabelText(/Why is this a different person/), { target: { value: 'Brothers share the shop PAN copy' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm details' })); });
    const fd = (confirmFieldsAction.mock.calls.at(-1) as unknown as [unknown, FormData])[1];
    expect(fd.get('overrideConfirmed')).toBe('on');
    expect(JSON.parse(String(fd.get('candidateIds')))).toEqual(['other-1']);
    expect(fd.get('overrideReason')).toBe('Brothers share the shop PAN copy');
  });
});
