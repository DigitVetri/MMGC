import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import { messages } from '@/i18n/messages';

// Final review P-M18: the customer's WhatsApp receipt names a gold loan only when it is one (an EMI loan is "loan").
describe('WhatsApp receipt text', () => {
  const t = createTranslator({ locale: 'en', messages, namespace: 'payments.wa' });
  const v = { name: 'Kumar', amount: '₹2,000', date: '3 Dec 2026', loan: 'GRC1001', receipt: 'GRC-R1' };
  it('gold loan vs any other loan, in English and Tamil', () => {
    expect(t('en', { ...v, type: 'GOLD' })).toContain('your gold loan GRC1001');
    expect(t('en', { ...v, type: 'BIKE' })).toContain('your loan GRC1001');
    expect(t('en', { ...v, type: 'BIKE' })).not.toContain('gold');
    expect(t('ta', { ...v, type: 'GOLD' })).toContain('நகைக் கடன் GRC1001');
    expect(t('ta', { ...v, type: 'CAR' })).not.toContain('நகைக்');
  });
});
