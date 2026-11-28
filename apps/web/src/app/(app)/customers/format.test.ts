import { describe, expect, it } from 'vitest';
import { formatDateIN } from './format';

describe('formatDateIN', () => {
  it('shows dates as DD-MM-YYYY', () => {
    expect(formatDateIN('1980-05-17')).toBe('17-05-1980');
    expect(formatDateIN(null)).toBe('');
    expect(formatDateIN('')).toBe('');
    expect(formatDateIN('17/05/1980')).toBe('17/05/1980');
  });
});
