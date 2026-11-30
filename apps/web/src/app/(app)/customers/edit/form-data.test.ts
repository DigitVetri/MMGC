import { describe, expect, it } from 'vitest';
import { detailsFromForm, phoneFromForm } from './form-data';

const fd = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};

describe('customer edit forms → service input', () => {
  it('details: the edited fields, the version the form was loaded at, and no override unless confirmed with a reason', () => {
    const r = detailsFromForm(fd({
      customerId: 'c1', version: '7', fullName: ' Kumar R ', nickname: '', careOf: 'S/O Ramasamy', dob: '1980-05-17', gender: 'MALE',
      address: '12 Gandhi St', pincode: '641001', preferredLanguage: 'ta', candidateIds: '["d1"]', overrideReason: 'Brother',
    }));
    expect(r).toEqual({
      customerId: 'c1', version: 7,
      patch: { fullName: ' Kumar R ', nickname: '', careOf: 'S/O Ramasamy', dob: '1980-05-17', gender: 'MALE', address: '12 Gandhi St', pincode: '641001', preferredLanguage: 'ta' },
    });
    const confirmed = detailsFromForm(fd({ customerId: 'c1', version: '7', fullName: 'K', address: 'a', overrideConfirmed: 'on', overrideReason: 'Brother of the other one', candidateIds: '["d1","d2"]' }));
    expect(confirmed.patch.duplicateOverride).toEqual({ reason: 'Brother of the other one', candidateIds: ['d1', 'd2'] });
  });

  it('decision Q5: a UPI id to add is passed on trimmed; a blank one adds nothing', () => {
    expect(detailsFromForm(fd({ customerId: 'c1', version: '1', fullName: 'K', address: 'a', upiId: '  kumar@okaxis ' })).patch.upiId).toBe('kumar@okaxis');
    expect(detailsFromForm(fd({ customerId: 'c1', version: '1', fullName: 'K', address: 'a', upiId: '' })).patch).not.toHaveProperty('upiId');
  });
  it('a bad version or candidate list is refused (the form was tampered with or is stale)', () => {
    expect(() => detailsFromForm(fd({ customerId: 'c1', version: 'x', fullName: 'K', address: 'a' }))).toThrow();
    expect(() => detailsFromForm(fd({ customerId: 'c1', version: '1', fullName: 'K', address: 'a', overrideConfirmed: 'on', overrideReason: 'x', candidateIds: '{' }))).toThrow();
  });

  it('phone: number, label, flags and version; an empty phone id means a new number', () => {
    expect(phoneFromForm(fd({ customerId: 'c1', version: '3', phoneId: '', phone: '98765 43210', label: 'Son', whatsapp: 'on' }))).toEqual({
      customerId: 'c1', version: 3, phoneId: null, input: { phone: '98765 43210', label: 'Son', whatsapp: true, isPrimary: false },
    });
    expect(phoneFromForm(fd({ customerId: 'c1', version: '3', phoneId: 'p1', phone: '9876543210', isPrimary: 'on' })).input).toMatchObject({ isPrimary: true, whatsapp: false });
  });
});
