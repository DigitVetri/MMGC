import { describe, expect, it } from 'vitest';
import { COMPLAINT_CATEGORIES, COMPLAINT_STATUSES, CUSTOMER_EVENT_KINDS, LOAN_STATUSES, REFERRAL_PARTNER_TYPES, RISK_FLAGS } from '@mmgc/domain';
import { messages } from '@/i18n/messages';

describe('T4 labels cover every enum value', () => {
  it('timeline kinds, risk flags, loan statuses', () => {
    for (const k of CUSTOMER_EVENT_KINDS) expect(messages.customer360.timeline.kinds, k).toHaveProperty(k);
    for (const f of RISK_FLAGS) expect(messages.customer360.riskFlags, f).toHaveProperty(f);
    for (const s of LOAN_STATUSES) expect(messages.customer360.loanStatus, s).toHaveProperty(s);
  });
  it('complaint categories and statuses, partner types', () => {
    for (const c of COMPLAINT_CATEGORIES) expect(messages.relationships.complaints.categories, c).toHaveProperty(c);
    for (const s of COMPLAINT_STATUSES) expect(messages.relationships.complaints.statuses, s).toHaveProperty(s);
    for (const t of REFERRAL_PARTNER_TYPES) expect(messages.relationships.referrals.types, t).toHaveProperty(t);
  });
});
