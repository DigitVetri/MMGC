import { describe, expect, it } from 'vitest';
import { goldLoanAppraisalHref, goldLoanRequestHref, goldLoanResubmitOnHref, loanHref, newLoanHref, registerCustomerForLoanHref } from './loan-links';
import { safeNext } from './safe-next';

const ID = '3f2b1c9e-0d4a-4b8e-9f00-123456789abc';

describe('loan links', () => {
  it('carry only the opaque id', () => {
    expect(loanHref(ID)).toBe(`/loans/${ID}`);
    expect(newLoanHref()).toBe('/loans/new');
    expect(newLoanHref(ID)).toBe(`/loans/new?customer=${ID}`);
    expect(goldLoanAppraisalHref(ID)).toBe(`/loans/new?appraisal=${ID}`);
    expect(goldLoanRequestHref(ID)).toBe(`/loans/new?request=${ID}`);
    expect(goldLoanResubmitOnHref(ID, 'b')).toBe(`/loans/new?request=${ID}&use=b`);
  });
  it('registering a new customer from the journey comes back to it through a safe `next`', () => {
    const u = new URL(registerCustomerForLoanHref, 'http://x.invalid');
    expect(u.pathname).toBe('/customers/new');
    expect(safeNext(u.searchParams.get('next')!)).toBe('/loans/new?service=gold');
  });
  it('encode anything unexpected', () => {
    expect(loanHref('a/b?c')).toBe('/loans/a%2Fb%3Fc');
  });
});
