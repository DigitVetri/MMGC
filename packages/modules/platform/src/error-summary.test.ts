import { describe, expect, it } from 'vitest';
import { ValidationError } from './errors';
import { errorSummary } from './error-summary';

describe('errorSummary (shared by web and worker logs)', () => {
  it('keeps name, cause-chain code, digest and frames; never the message, except our DomainErrors', () => {
    const cause = Object.assign(new Error('phone 9876543210'), { code: '23505' });
    const s = errorSummary(Object.assign(new Error('Failed query: … 9876543210'), { cause }));
    expect(s).toMatchObject({ name: 'Error', code: '23505', digest: null });
    expect(s.stack).toMatch(/^ {4}at /);
    expect(JSON.stringify(s)).not.toContain('9876543210');
    expect(errorSummary(new ValidationError('Fix the fields.'))).toMatchObject({ message: 'Fix the fields.' });
  });
});
