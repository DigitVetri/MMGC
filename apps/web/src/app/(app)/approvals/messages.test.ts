import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import { messages } from '@/i18n/messages';

// Action items carry the step code; the message turns it into the label (custom codes use the readable fallback).
describe('workflow action item messages', () => {
  const t = createTranslator({ locale: 'en', messages, namespace: 'workflow.actionItems' });
  it('names a known step through i18n', () => {
    expect(t('stepPending', { ref: 'REQ000001', step: 'OH_APPROVAL', stepName: 'Oh approval', customer: 'Kumar' }))
      .toBe('REQ000001: OH approval for Kumar is waiting for you');
    expect(t('returned', { ref: 'REQ000002', step: 'APPRAISER_CHECK', stepName: 'x', customer: 'Ravi' }))
      .toBe('REQ000002: Ravi’s request was sent back at Appraiser check. Correct it and send it again');
  });
  it('a custom step code falls back to its readable name', () => {
    expect(t('stepOverdue', { ref: 'REQ000003', step: 'BRANCH_REVIEW', stepName: 'Branch review', customer: 'Kumar' }))
      .toBe('REQ000003: Branch review for Kumar is past its deadline');
  });
});
