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
  it('final review P-M20: MD_CONFIRM (the IMPORTED_SCHEME_ASSIGN step) has its own label', () => {
    expect(t('stepPending', { ref: 'REQ000004', step: 'MD_CONFIRM', stepName: 'Md confirm', customer: 'Kumar' }))
      .toBe('REQ000004: MD confirmation for Kumar is waiting for you');
    const steps = createTranslator({ locale: 'en', messages, namespace: 'workflow.steps' });
    expect(steps('MD_CONFIRM')).toBe('MD confirmation');
  });
  it('final review P-I2: the "carry it out" item names the request type', () => {
    expect(t('toComplete', { ref: 'REQ000005', type: 'LOAN_PART_RELEASE', customer: 'Kumar' }))
      .toBe('REQ000005: Kumar’s part release is approved. Carry it out now, or withdraw the approval if it can no longer be done');
    expect(t('toComplete', { ref: 'REQ000006', type: 'SOMETHING', customer: 'Ravi' })).toContain('Ravi’s request is approved');
  });
});
