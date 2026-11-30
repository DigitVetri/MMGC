import { describe, expect, it } from 'vitest';
import {
  fileLooksLike, findMismatches, maskExtractedForStorage, maskNumbersInText, prepareConfirmedFields, safeFileName, sniffDocumentMime,
} from './document-fields';
import { addDays, todayIST } from '@mmgc/domain';
import { SAMPLE } from './testing/memory-s3';

describe('fileLooksLike', () => {
  it('checks the leading bytes of each allowed type', () => {
    expect(fileLooksLike(SAMPLE.jpeg(), 'image/jpeg')).toBe(true);
    expect(fileLooksLike(SAMPLE.png(), 'image/png')).toBe(true);
    expect(fileLooksLike(SAMPLE.webp(), 'image/webp')).toBe(true);
    expect(fileLooksLike(SAMPLE.pdf(), 'application/pdf')).toBe(true);
    expect(fileLooksLike(SAMPLE.pdf(), 'image/jpeg')).toBe(false);
    expect(fileLooksLike(SAMPLE.jpeg(), 'text/html')).toBe(false);
  });
});

describe('sniffDocumentMime', () => {
  it('names the real type of the bytes', () => {
    expect(sniffDocumentMime(SAMPLE.jpeg())).toBe('image/jpeg');
    expect(sniffDocumentMime(SAMPLE.pdf())).toBe('application/pdf');
    expect(sniffDocumentMime(new TextEncoder().encode('GIF89a'))).toBeNull();
  });
});

describe('date of birth upper bound (M-10)', () => {
  it('accepts today in India and refuses tomorrow', () => {
    const today = todayIST();
    expect(prepareConfirmedFields('PAN', { dob: today }).stored.dob).toBe(today);
    expect(() => prepareConfirmedFields('PAN', { dob: addDays(today, 1) })).toThrow();
  });
});

describe('safeFileName', () => {
  it('drops paths, quotes and control characters', () => {
    expect(safeFileName('C:\\Users\\a\\pan "front".jpg')).toBe('pan front.jpg');
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('\u0000\n')).toBeNull();
    expect(safeFileName(null)).toBeNull();
  });
  it('m3: masks Aadhaar, PAN and account numbers even when joined to the name by _ or -', () => {
    expect(safeFileName('PAN_ABCPE1234F.jpg')).not.toContain('ABCPE1234F');
    expect(safeFileName('ABCPE1234F_pan.jpg')).not.toContain('ABCPE1234F');
    expect(safeFileName('eaadhaar-234123412346.pdf')).not.toContain('234123412346');
    expect(safeFileName('passbook_acct_12345678901.jpg')).toBe('passbook_acct_XXXX8901.jpg');
    expect(safeFileName('cheque-123456789012.jpg')).not.toContain('123456789012');
    expect(safeFileName('IMG_0042.jpg')).toBe('IMG_0042.jpg');
  });
});

describe('masking', () => {
  it('masks full numbers in free text and keeps only last 4 / masked values for number fields', () => {
    expect(maskNumbersInText('Aadhaar 2341 2341 2346, PAN abcpe1234f, a/c 0012-3456-7890-12')).toBe(
      'Aadhaar XXXX XXXX 2346, PAN XXXXXX234F, a/c XXXX9012',
    );
    expect(maskNumbersInText('Born 1980-05-01, pin 641002')).toBe('Born 1980-05-01, pin 641002');
    expect(maskExtractedForStorage({ aadhaarLast4: '234123412346', pan: 'ABCPE1234F', accountNumber: '123456789012', name: ' A ', x: '' }))
      .toEqual({ aadhaarLast4: '2346', pan: 'XXXXXX234F', accountNumber: 'XXXX9012', name: 'A', x: null });
  });
});

describe('prepareConfirmedFields', () => {
  it('normalises values and sends full numbers to the vault', () => {
    const r = prepareConfirmedFields('CHEQUE', { accountHolderName: 'K Selvam', ifsc: 'sbin0001234', accountNumber: '1234 5678 9012', bankName: 'SBI' });
    expect(r.stored).toEqual({ accountHolderName: 'K Selvam', ifsc: 'SBIN0001234', accountNumber: 'XXXX9012', bankName: 'SBI' });
    expect(r.vault).toEqual([{ kind: 'BANK_ACCOUNT', value: '123456789012', ifsc: 'SBIN0001234', bankName: 'SBI' }]);
    expect(prepareConfirmedFields('AADHAAR', { gender: 'female', pincode: '641 002', aadhaarLast4: '2346' }).stored)
      .toEqual({ gender: 'F', pincode: '641002', aadhaarLast4: '2346' });
  });
  it('leaves an already-masked value alone (nothing new for the vault)', () => {
    expect(prepareConfirmedFields('PAN', { pan: 'XXXXXX234F' })).toEqual({ stored: { pan: 'XXXXXX234F' }, vault: [] });
  });
  it('names every bad field', () => {
    try {
      prepareConfirmedFields('PAN', { pan: 'nope', dob: '2999-01-01', colour: 'blue' });
      expect.unreachable();
    } catch (e) {
      expect((e as { fieldErrors: Record<string, string> }).fieldErrors).toEqual({
        pan: expect.stringMatching(/PAN/), dob: expect.stringMatching(/date/), colour: expect.stringMatching(/belong/),
      });
    }
    expect(() => prepareConfirmedFields('PHOTO', { name: 'x' })).toThrow();
  });
});

describe('findMismatches', () => {
  const customer = { fullName: 'Kumar Selvam', aadhaarName: null, dob: '1980-05-01' };
  it('flags names and dates of birth that differ from the customer record', () => {
    expect(findMismatches({
      customer,
      documents: [
        { type: 'PAN', extracted: { name: 'KUMAR SELVAM', dob: '1980-05-01' } },
        { type: 'AADHAAR', extracted: { name: 'Rajesh', dob: '1981-01-01' } },
        { type: 'PASSBOOK', extracted: { accountHolderName: 'K Selvam' } },
        { type: 'PHOTO', extracted: null },
      ],
    })).toEqual(['DOB:AADHAAR', 'NAME:AADHAAR']);
  });
  it('without a DOB on record, compares documents with each other', () => {
    expect(findMismatches({
      customer: { ...customer, dob: null },
      documents: [{ type: 'AADHAAR', extracted: { dob: '1980-05-01' } }, { type: 'PAN', extracted: { dob: '1980-05-02' } }],
    })).toEqual(['DOB:PAN']);
  });
});
