import { describe, expect, it } from 'vitest';
import { IMPORT_TARGET_FIELDS, SENSITIVE_IMPORT_FIELDS, importCellAad } from './types';
import { importS3Key } from './imports';

describe('import contract', () => {
  it('target field names are unique and include the sensitive ones', () => {
    const names = IMPORT_TARGET_FIELDS.map((f) => f.field);
    expect(new Set(names).size).toBe(names.length);
    for (const f of SENSITIVE_IMPORT_FIELDS) expect(names).toContain(f);
  });
  it('import files live under imports/ and cells are bound to their batch', () => {
    expect(importS3Key('b1', 'xlsx')).toBe('imports/b1.xlsx');
  });
  it('an encrypted cell is bound to its batch, row and field (T0 review)', () => {
    expect(importCellAad('b1', 12, 'aadhaar')).toBe('import:b1:12:aadhaar');
    expect(importCellAad('b1', 12, 'pan')).not.toBe(importCellAad('b1', 12, 'aadhaar'));
    expect(importCellAad('b1', 13, 'aadhaar')).not.toBe(importCellAad('b1', 12, 'aadhaar'));
    expect(() => importCellAad('b1', -1, 'aadhaar')).toThrow();
    expect(() => importCellAad('b1', 1.5, 'aadhaar')).toThrow();
    expect(() => importCellAad('', 1, 'aadhaar')).toThrow();
  });
});
