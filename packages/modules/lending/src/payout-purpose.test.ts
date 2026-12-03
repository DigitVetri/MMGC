// H (3b integration): the payout prepare form sends the request type's purpose (it sent LOAN_DISBURSAL for every
// request, so preparePayout refused every top-up, purchase and refund payout). One line per type that pays out.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REQUEST_TYPES } from '@mmgc/domain';
import { REQUEST_TYPE_REGISTRY } from '@mmgc/workflow';
import { payoutPurposeOfRequest } from './payout';

/** A db whose request lookup returns one row of `type` (or none). */
const dbWith = (type: string | null) => ({
  select: () => ({ from: () => ({ where: async () => (type ? [{ type }] : []) }) }),
}) as never;

describe('payoutPurposeOfRequest', () => {
  it.each([
    ['GOLD_LOAN', 'LOAN_DISBURSAL'],
    ['EMI_LOAN', 'LOAN_DISBURSAL'],
    ['LOAN_TOPUP', 'TOPUP'],
    ['GOLD_PURCHASE', 'GOLD_PURCHASE'],
    ['CREDIT_REFUND', 'REFUND'],
  ])('%s → %s', async (type, purpose) => {
    expect(await payoutPurposeOfRequest(dbWith(type), randomUUID())).toBe(purpose);
  });
  it('covers every request type whose chain pays out, and none other', async () => {
    const paying = REQUEST_TYPES.filter((t) => REQUEST_TYPE_REGISTRY[t].payoutPurpose !== null).sort();
    expect(paying).toEqual(['CREDIT_REFUND', 'EMI_LOAN', 'GOLD_LOAN', 'GOLD_PURCHASE', 'LOAN_TOPUP']);
    for (const t of REQUEST_TYPES.filter((x) => !paying.includes(x))) expect(await payoutPurposeOfRequest(dbWith(t), randomUUID()), t).toBeNull();
  });
  it('a missing request or a malformed id gives null (preparePayout refuses with its own message)', async () => {
    expect(await payoutPurposeOfRequest(dbWith(null), randomUUID())).toBeNull();
    expect(await payoutPurposeOfRequest(dbWith('GOLD_LOAN'), 'not-a-uuid')).toBeNull();
  });
});
