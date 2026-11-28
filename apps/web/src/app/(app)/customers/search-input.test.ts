import { describe, expect, it } from 'vitest';
import { customerSearchQuery } from './search-input';

describe('customerSearchQuery', () => {
  it('treats a mobile number as a phone search (hashed on the server), anything else as name / CID text', () => {
    expect(customerSearchQuery(' 98765 43210 ')).toEqual({ phone: '98765 43210' });
    expect(customerSearchQuery('+91-9876543210')).toEqual({ phone: '+91-9876543210' });
    expect(customerSearchQuery('CID0187')).toEqual({ q: 'CID0187' });
    expect(customerSearchQuery('Kumar')).toEqual({ q: 'Kumar' });
    expect(customerSearchQuery('187')).toEqual({ q: '187' });
    expect(customerSearchQuery('   ')).toEqual({});
  });
});
