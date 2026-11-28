import { describe, expect, it } from 'vitest';
import {
  DRAFT_MAX_AGE_MS, clearDraft, draftFromData, draftKey, emptyWizard, loadDraft, nameMatchScore, qrDetailMismatches, saveDraft, stepErrors,
  toDedupeInput, toRegisterPayload, type WizardData,
} from './wizard-model';

const VALID_AADHAAR = '234123412346';

function filled(over: Partial<WizardData> = {}): WizardData {
  return {
    ...emptyWizard(),
    manual: true,
    aadhaarInput: VALID_AADHAAR,
    fullName: 'Kumar Ramasamy',
    dob: '1980-05-17',
    gender: 'MALE',
    address: '12 Gandhi Street',
    pincode: '641001',
    phones: [{ phone: '98765 43210', whatsapp: true, isPrimary: true }, { phone: '', whatsapp: false, isPrimary: false }],
    pan: 'abcpk1234f',
    panName: 'Kumar R',
    accountNumber: '1234 5678 9012',
    ifsc: 'sbin0001234',
    bankName: 'SBI',
    ...over,
  };
}

class MemoryStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

describe('draft (localStorage)', () => {
  it('never keeps full Aadhaar, PAN or account numbers, only what can stay on screen', () => {
    const d = draftFromData(filled());
    expect(d.aadhaarInput).toBe('');
    expect(d.pan).toBe('');
    expect(d.accountNumber).toBe('');
    expect(d.fullName).toBe('Kumar Ramasamy');
    expect(JSON.stringify(d)).not.toContain(VALID_AADHAAR);
    // A typed last 4 is not secret and is kept.
    expect(draftFromData(filled({ aadhaarInput: '2346' })).aadhaarInput).toBe('2346');
  });

  it('saves, loads and clears per staff member; a broken or blocked storage never throws', () => {
    const s = new MemoryStorage();
    saveDraft(s, 'staff-a', filled());
    const loaded = loadDraft(s, 'staff-a', { keepBranch: true })!;
    expect(loaded.data.fullName).toBe('Kumar Ramasamy');
    expect(loaded.data.pan).toBe('');
    expect(loaded.savedAt).toBeTypeOf('number');
    expect(s.getItem(draftKey('staff-a'))).not.toBeNull();
    // Another staff member on the same device never sees it.
    expect(loadDraft(s, 'staff-b', { keepBranch: true })).toBeNull();
    clearDraft(s, 'staff-a');
    expect(loadDraft(s, 'staff-a', { keepBranch: true })).toBeNull();
    s.setItem(draftKey('staff-a'), '{not json');
    expect(loadDraft(s, 'staff-a', { keepBranch: true })).toBeNull();
    const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
    expect(loadDraft(blocked, 'staff-a', { keepBranch: true })).toBeNull();
    expect(() => saveDraft(blocked, 'staff-a', filled())).not.toThrow();
    expect(() => clearDraft(blocked, 'staff-a')).not.toThrow();
    expect(loadDraft(null, 'staff-a', { keepBranch: true })).toBeNull();
  });

  it('drops drafts older than 12 hours, and restores the branch only for staff who may choose it', () => {
    const s = new MemoryStorage();
    const t0 = Date.UTC(2026, 10, 28, 4, 0, 0);
    saveDraft(s, 'staff-a', filled({ branchId: 'b2' }), t0);
    expect(loadDraft(s, 'staff-a', { keepBranch: true, now: t0 + DRAFT_MAX_AGE_MS - 1 })!.data.branchId).toBe('b2');
    expect(loadDraft(s, 'staff-a', { keepBranch: false, now: t0 + 1 })!.data.branchId).toBe('');
    expect(loadDraft(s, 'staff-a', { keepBranch: true, now: t0 + DRAFT_MAX_AGE_MS + 1 })).toBeNull();
    expect(s.getItem(draftKey('staff-a'))).toBeNull();
  });
});

describe('qrDetailMismatches', () => {
  it('lists QR fields that were changed (ignoring case, spaces and punctuation)', () => {
    const q = { name: 'Kumar Ramasamy', address: '12, Gandhi St', pincode: '641001', careOf: 'S/O Ramasamy' };
    expect(qrDetailMismatches(q, { fullName: 'kumar  ramasamy', address: '12 gandhi st', pincode: '641001', careOf: 'S/O Ramasamy' })).toEqual([]);
    expect(qrDetailMismatches(q, { fullName: 'Kumar R', address: 'Other', pincode: '641002', careOf: '' })).toEqual(['fullName', 'address', 'pincode', 'careOf']);
  });
});

describe('toRegisterPayload', () => {
  it('builds the service input: full Aadhaar to the vault, blank phone rows dropped, bank only when given', () => {
    const p = toRegisterPayload(filled(), []);
    expect(p).toMatchObject({
      fullName: 'Kumar Ramasamy', aadhaarNumber: VALID_AADHAAR, aadhaarLast4: null, address: '12 Gandhi Street', pan: 'abcpk1234f',
      bankAccount: { accountNumber: '1234 5678 9012', ifsc: 'sbin0001234', bankName: 'SBI' }, duplicateOverride: null,
      marketingOptIn: false,
    });
    expect(toRegisterPayload(filled({ marketingOptIn: true }), []).marketingOptIn).toBe(true);
    expect(p.phones).toEqual([{ phone: '98765 43210', whatsapp: true, isPrimary: true }]);
    const last4 = toRegisterPayload(filled({ aadhaarInput: '2346', accountNumber: '', pan: ' ' }), []);
    expect(last4).toMatchObject({ aadhaarNumber: null, aadhaarLast4: '2346', bankAccount: null, pan: null });
  });

  it('uses the QR last 4 and Aadhaar name when a QR was read', () => {
    const p = toRegisterPayload(filled({
      manual: false, aadhaarInput: '',
      qr: { status: 'VERIFIED', name: 'KUMAR R', dob: '1980-05-17', gender: 'MALE', careOf: '', address: 'A', pincode: '641001', aadhaarLast4: '9876', hasMobileHash: true },
    }), []);
    expect(p).toMatchObject({ aadhaarLast4: '9876', aadhaarNumber: null, aadhaarName: 'KUMAR R' });
  });

  it('carries the duplicate override only when confirmed', () => {
    const ids = ['3f1c1a8e-2b1d-4c5e-9f00-1a2b3c4d5e6f'];
    expect(toRegisterPayload(filled({ override: { confirmed: false, reason: 'x' } }), ids).duplicateOverride).toBeNull();
    expect(toRegisterPayload(filled({ override: { confirmed: true, reason: 'Twin brother' } }), ids).duplicateOverride)
      .toEqual({ reason: 'Twin brother', candidateIds: ids });
    expect(toDedupeInput(filled())).toEqual({
      fullName: 'Kumar Ramasamy', dob: '1980-05-17', phones: ['98765 43210'], aadhaarLast4: null, aadhaarNumber: VALID_AADHAAR, pan: 'abcpk1234f',
    });
  });
});

describe('stepErrors', () => {
  it('step 1 needs a QR or the manual choice, and a valid number when typed', () => {
    expect(stepErrors('aadhaar', { ...emptyWizard() }, 0)).toEqual({ aadhaar: 'chooseAadhaarPath' });
    expect(stepErrors('aadhaar', filled({ aadhaarInput: '1234 5678 9012' }), 0)).toEqual({ aadhaarInput: 'aadhaarInvalid' });
    expect(stepErrors('aadhaar', filled({ aadhaarInput: '12' }), 0)).toEqual({ aadhaarInput: 'aadhaarInvalid' });
    expect(stepErrors('aadhaar', filled({ aadhaarInput: '' }), 0)).toEqual({});
    expect(stepErrors('aadhaar', filled(), 0)).toEqual({});
  });

  it('step 2 checks name, address, pincode, date of birth and phones', () => {
    expect(stepErrors('details', filled(), 0)).toEqual({});
    expect(stepErrors('details', filled({ fullName: ' K ', address: '', pincode: '0123', dob: '2999-01-01' }), 0)).toEqual({
      fullName: 'nameRequired', address: 'addressRequired', pincode: 'pincodeInvalid', dob: 'dobInvalid',
    });
    expect(stepErrors('details', filled({ phones: [{ phone: '', whatsapp: false, isPrimary: true }] }), 0)).toEqual({ phones: 'phoneRequired' });
    expect(stepErrors('details', filled({ phones: [{ phone: '12345', whatsapp: false, isPrimary: true }] }), 0)).toEqual({ 'phones.0': 'phoneInvalid' });
    expect(stepErrors('details', filled({ phones: [{ phone: '9876543210', whatsapp: false, isPrimary: true }, { phone: '+91 98765 43210', whatsapp: false, isPrimary: false }] }), 0))
      .toEqual({ 'phones.1': 'phoneRepeated' });
  });

  it('step 3 checks PAN, account number and IFSC formats', () => {
    expect(stepErrors('kyc', filled(), 0)).toEqual({});
    expect(stepErrors('kyc', filled({ pan: 'ABC', accountNumber: '12', ifsc: 'X' }), 0)).toEqual({
      pan: 'panInvalid', accountNumber: 'accountInvalid', ifsc: 'ifscInvalid',
    });
    expect(stepErrors('kyc', filled({ ifsc: '' }), 0)).toEqual({ ifsc: 'ifscRequired' });
    expect(stepErrors('kyc', filled({ pan: '', accountNumber: '', ifsc: '' }), 0)).toEqual({});
  });

  it('step 4 needs "a different person" and a reason when there are possible duplicates', () => {
    expect(stepErrors('duplicates', filled(), 0)).toEqual({});
    expect(stepErrors('duplicates', filled(), 2)).toEqual({ override: 'overrideRequired' });
    expect(stepErrors('duplicates', filled({ override: { confirmed: true, reason: 'abc' } }), 2)).toEqual({ overrideReason: 'overrideReasonRequired' });
    expect(stepErrors('duplicates', filled({ override: { confirmed: true, reason: 'Twin brother' } }), 2)).toEqual({});
  });
});

describe('nameMatchScore', () => {
  it('scores a name against the Aadhaar name, null when either is missing', () => {
    expect(nameMatchScore('Kumar Ramasamy', 'R Kumar')).toBeGreaterThan(0.5);
    expect(nameMatchScore('Kumar Ramasamy', 'Kumar Ramasamy')).toBe(1);
    expect(nameMatchScore('', 'Kumar')).toBeNull();
  });
});
