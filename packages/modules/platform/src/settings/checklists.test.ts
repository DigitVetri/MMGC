import { describe, expect, it } from 'vitest';
import { SETTINGS, parseSettingValue } from './registry';
import { ValidationError } from '../errors';

describe('documents.checklists setting', () => {
  it('has a valid default with a registration checklist', () => {
    const v = parseSettingValue('documents.checklists', SETTINGS['documents.checklists'].default);
    const reg = v.find((c) => c.requestType === 'REGISTRATION')!;
    expect(reg.items.map((i) => i.code)).toEqual(['AADHAAR', 'PAN', 'PHOTO', 'PASSBOOK']);
  });
  it('refuses duplicate request types or item codes and unknown document types', () => {
    const item = { code: 'A', label: 'A', documentType: 'PAN', required: true };
    expect(() => parseSettingValue('documents.checklists', [
      { requestType: 'X', label: 'X', items: [item] }, { requestType: 'X', label: 'Y', items: [item] },
    ])).toThrow(ValidationError);
    expect(() => parseSettingValue('documents.checklists', [{ requestType: 'X', label: 'X', items: [item, item] }])).toThrow(ValidationError);
    expect(() => parseSettingValue('documents.checklists', [{ requestType: 'X', label: 'X', items: [{ ...item, documentType: 'NOPE' }] }]))
      .toThrow(ValidationError);
  });
});
