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
  rejectionReason: null, expiryDate: null, uploadedByName: 'Arun', uploadedAt: '2026-11-28T05:00:00.000Z', supersededAt: null,
  viewUrl: '/api/documents/d1/file?t=x', downloadUrl: '/api/documents/d1/file?t=x&download=1', fieldNames: ['name', 'fatherName', 'dob', 'pan'],
  aiReadable: true,
};

const show = (aiOn: boolean) => render(
  <NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Kolkata">
    <DocumentsList customerId="c1" current={[pan]} history={[]} perms={{ upload: true, verify: false, auditPack: false }} aiOn={aiOn} today="2026-11-28" />
  </NextIntlClientProvider>,
);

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
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm details' })); });
    const fd = (confirmFieldsAction.mock.calls[0] as unknown as [unknown, FormData])[1];
    expect(JSON.parse(String(fd.get('fields')))).toEqual({ name: 'KUMAR SELVAM', fatherName: '', dob: '', pan: 'ABCPE1234G' });
    expect(fd.get('documentId')).toBe('d1');
  });

  it('without AI, offers manual entry only', () => {
    show(false);
    fireEvent.click(screen.getByRole('button', { name: /Details of PAN card/ }));
    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    expect(screen.getByText('AI reading is switched off. Type the details from the document.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm details' })).toBeTruthy();
  });
});
