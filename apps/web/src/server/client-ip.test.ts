import { describe, expect, it } from 'vitest';
import { clientIpFromForwardedFor } from './client-ip';

describe('clientIpFromForwardedFor', () => {
  it('ignores the header when no proxy is trusted', () => {
    expect(clientIpFromForwardedFor('1.2.3.4, 5.6.7.8', 0)).toBeNull();
  });
  it('takes the entry added by the single trusted proxy, not a spoofed leading one', () => {
    expect(clientIpFromForwardedFor('6.6.6.6, 203.0.113.9', 1)).toBe('203.0.113.9');
  });
  it('counts hops from the right', () => {
    expect(clientIpFromForwardedFor('6.6.6.6, 203.0.113.9, 10.0.0.1', 2)).toBe('203.0.113.9');
  });
  it('returns null when the chain is shorter than the hops or the header is missing', () => {
    expect(clientIpFromForwardedFor('203.0.113.9', 2)).toBeNull();
    expect(clientIpFromForwardedFor(null, 1)).toBeNull();
  });
});
