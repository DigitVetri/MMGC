import { describe, expect, it } from 'vitest';
import {
  CID_PATTERN, DOCUMENT_TYPES, DOCUMENT_TYPE_ID_NUMBER, RESTRICTED_DOCUMENT_TYPES, formatCid, isRestrictedDocumentType, parseCid,
} from './customer';

describe('CID', () => {
  it('formats with at least 4 digits', () => {
    expect(formatCid(1)).toBe('CID0001');
    expect(formatCid(187)).toBe('CID0187');
    expect(formatCid(12345)).toBe('CID12345');
  });
  it('rejects a non-positive or non-integer number', () => {
    expect(() => formatCid(0)).toThrow(RangeError);
    expect(() => formatCid(1.5)).toThrow(RangeError);
  });
  it('parses a CID (case and spaces forgiven) or returns null', () => {
    expect(parseCid('CID0187')).toBe(187);
    expect(parseCid(' cid 0187 ')).toBe(187);
    expect(parseCid('CID187')).toBeNull();
    expect(parseCid('0187')).toBeNull();
    expect(parseCid('CIDABCD')).toBeNull();
  });
  it('the pattern matches the database check', () => {
    expect(CID_PATTERN.test('CID0001')).toBe(true);
    expect(CID_PATTERN.test('CID001')).toBe(false);
  });
});

describe('restricted document types (C1: images that show a full Aadhaar, PAN or account number)', () => {
  it('every document type declares which vault number its image shows (or none)', () => {
    expect(Object.keys(DOCUMENT_TYPE_ID_NUMBER).sort()).toEqual([...DOCUMENT_TYPES].sort());
  });
  it('Aadhaar (front/back, e-Aadhaar), PAN, passbook and cancelled cheque are restricted; a face photo is not', () => {
    expect([...RESTRICTED_DOCUMENT_TYPES].sort()).toEqual(['AADHAAR', 'CHEQUE', 'PAN', 'PASSBOOK']);
    expect(DOCUMENT_TYPE_ID_NUMBER.PASSBOOK).toBe('BANK_ACCOUNT');
    expect(DOCUMENT_TYPE_ID_NUMBER.CHEQUE).toBe('BANK_ACCOUNT');
    expect(isRestrictedDocumentType('AADHAAR')).toBe(true);
    expect(isRestrictedDocumentType('PHOTO')).toBe(false);
    expect(isRestrictedDocumentType('VOTER_ID')).toBe(false);
  });
  it('the set is derived from the per-type map (one source of truth)', () => {
    expect(RESTRICTED_DOCUMENT_TYPES).toEqual(DOCUMENT_TYPES.filter((t) => DOCUMENT_TYPE_ID_NUMBER[t] !== null));
  });
});
