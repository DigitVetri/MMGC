import { describe, expect, it } from 'vitest';
import { parseCustomerKey } from './customer-key';

describe('parseCustomerKey (the [cid] URL segment)', () => {
  it('accepts a CID in any case / spacing, or a uuid', () => {
    expect(parseCustomerKey('CID0187')).toBe('CID0187');
    expect(parseCustomerKey('cid%200187')).toBe('CID0187');
    expect(parseCustomerKey('3f1c2a4e-1b2c-4d5e-8f90-1234567890ab')).toBe('3f1c2a4e-1b2c-4d5e-8f90-1234567890ab');
  });
  it('rejects anything else (including a broken % escape) so the page shows not found instead of an error', () => {
    for (const bad of ['%E0%A4%A', 'CID12', 'DROP TABLE', '', 'x'.repeat(300), 'CID0187x']) expect(parseCustomerKey(bad)).toBeNull();
  });
});
