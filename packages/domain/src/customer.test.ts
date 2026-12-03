import { describe, expect, it } from 'vitest';
import {
  CID_PATTERN, DOCUMENT_TYPES, DOCUMENT_TYPE_ID_NUMBER, DOCUMENT_TYPE_RESTRICTED, RESTRICTED_DOCUMENT_TYPES, formatCid, isRestrictedDocumentType, parseCid,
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

describe('restricted document types (C1 + m4, decision 30 Nov: every identity document, bank papers and OTHER)', () => {
  it('every document type declares which vault number its image shows (or none)', () => {
    expect(Object.keys(DOCUMENT_TYPE_ID_NUMBER).sort()).toEqual([...DOCUMENT_TYPES].sort());
    expect(DOCUMENT_TYPE_ID_NUMBER.PASSBOOK).toBe('BANK_ACCOUNT');
    expect(DOCUMENT_TYPE_ID_NUMBER.CHEQUE).toBe('BANK_ACCOUNT');
  });
  it('every document type declares whether its image is restricted (a new type has to decide)', () => {
    expect(Object.keys(DOCUMENT_TYPE_RESTRICTED).sort()).toEqual([...DOCUMENT_TYPES].sort());
  });
  it('Aadhaar (front/back, e-Aadhaar), PAN, voter ID, driving licence, passport, passbook, cancelled cheque, OTHER and a payment proof are restricted; only the face photo and the generated loan PDFs are not', () => {
    expect([...RESTRICTED_DOCUMENT_TYPES].sort()).toEqual(
      ['AADHAAR', 'CHEQUE', 'DRIVING_LICENCE', 'OTHER', 'PAN', 'PASSBOOK', 'PASSPORT', 'PAYMENT_PROOF', 'VOTER_ID'],
    );
    expect(DOCUMENT_TYPES.filter((t) => !isRestrictedDocumentType(t)).sort()).toEqual([
      'APPRAISAL_SLIP', 'LOAN_AGREEMENT', 'PAYOUT_RECEIPT', 'PHOTO',
      // Stage 3b: generated servicing / purchase PDFs, the signed consent photo and vehicle papers show no vault number.
      'CLOSURE_SLIP', 'FORECLOSURE_QUOTE', 'PART_RELEASE_SLIP', 'PAYMENT_RECEIPT', 'PURCHASE_CONSENT', 'PURCHASE_SLIP', 'TOPUP_ADDENDUM',
      'VEHICLE_INSURANCE', 'VEHICLE_RC',
      // Stage 5: lender receipts / closure slips and the generated takeover papers show no vault number.
      'FUNDED_TAKEOVER_AGREEMENT', 'LENDER_AUTHORITY_LETTER', 'LENDER_CLOSURE_SLIP', 'LENDER_RECEIPT', 'NEW_LENDER_COMMITMENT', 'TAKEOVER_ACK', 'TAKEOVER_UNDERTAKING',
    ].sort());
    expect(DOCUMENT_TYPE_ID_NUMBER.PAYMENT_PROOF).toBe('BANK_ACCOUNT');
  });
  it('every type whose image shows a vault number is restricted', () => {
    for (const t of DOCUMENT_TYPES) if (DOCUMENT_TYPE_ID_NUMBER[t] !== null) expect(isRestrictedDocumentType(t)).toBe(true);
  });
  it('the set is derived from the per-type map (one source of truth)', () => {
    expect(RESTRICTED_DOCUMENT_TYPES).toEqual(DOCUMENT_TYPES.filter((t) => DOCUMENT_TYPE_RESTRICTED[t]));
  });
});
