// Owner: 3a track F. Links into the loan pages and the gold-loan journey, for other screens (Customer 360 Loans tab,
// My actions, Approvals). Only opaque ids go into these URLs — never a name, phone or CID (no personal data in URLs).

const id = (v: string) => encodeURIComponent(v);

/** The booked loan's page. */
export const loanHref = (loanId: string): string => `/loans/${id(loanId)}`;

/** "What does the customer want?" — optionally with the customer already chosen (e.g. from Customer 360). */
export const newLoanHref = (customerId?: string | null): string => (customerId ? `/loans/new?customer=${id(customerId)}` : '/loans/new');

/** Continue the gold-loan journey with a completed appraisal (the `appraisal.completed` action item uses this). */
export const goldLoanAppraisalHref = (appraisalId: string): string => `/loans/new?appraisal=${id(appraisalId)}`;

/** A submitted gold-loan request's status (and, when it was sent back, its edit form). */
export const goldLoanRequestHref = (requestId: string): string => `/loans/new?request=${id(requestId)}`;

/** A sent-back request's edit form on another appraisal of the same customer (instead of the request's own). */
export const goldLoanResubmitOnHref = (requestId: string, appraisalId: string): string =>
  `${goldLoanRequestHref(requestId)}&use=${id(appraisalId)}`;

/**
 * "Register a new customer" from the journey. `next` (a same-site path, read with safeNext) brings staff back to the
 * journey; the registration screen adds `customer=<new id>` to it so the journey continues with that customer.
 */
export const registerCustomerForLoanHref = `/customers/new?next=${encodeURIComponent('/loans/new?service=gold')}`;
