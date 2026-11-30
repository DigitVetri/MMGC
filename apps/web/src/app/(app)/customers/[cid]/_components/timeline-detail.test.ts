import { describe, expect, it } from 'vitest';
import { messages } from '@/i18n/messages';
import { TIMELINE_FIELD_KEYS, timelineDetail } from './timeline-detail';

describe('timeline detail lines (summaries are masked at write time; only safe parts are shown)', () => {
  it('edited fields use labels, including T2\'s renamed audit keys (nameOnId, idLast4, qrStatus); unknown keys are dropped', () => {
    expect(timelineDetail('EDITED', { fields: ['fullName', 'nameOnId', 'idLast4', 'qrStatus', 'mystery'] })).toEqual({
      key: 'fields', fields: ['fullName', 'nameOnId', 'idLast4', 'qrStatus'],
    });
    expect(timelineDetail('EDITED', { fields: 'x' })).toBeNull();
    for (const k of TIMELINE_FIELD_KEYS) expect(messages.customer360.timeline.fields, k).toHaveProperty(k);
  });
  it('import: the loans on the sheet and where the customer starts in it; KYC: kind and last 4 only', () => {
    expect(timelineDetail('IMPORTED', { batchId: 'b', fileName: 'MASTER.xlsx', loans: 3, sheet: 'MASTER', row: 12 })).toEqual({
      key: 'imported', values: { loans: 3, sheet: 'MASTER', row: 12 },
    });
    expect(timelineDetail('KYC_REVEALED', { kind: 'AADHAAR', last4: '4823' })).toEqual({ key: 'kyc', values: { kind: 'AADHAAR', last4: '4823' } });
    expect(timelineDetail('KYC_STORED', { kind: 'PAN', last4: '1234', extra: 'ABCPE1234F' })).toEqual({ key: 'kyc', values: { kind: 'PAN', last4: '1234' } });
    expect(timelineDetail('KYC_STORED', { kind: 'SECRET', last4: '1' })).toBeNull();
  });
  it('risk flags added / removed; documents by type and version; anything else has no detail line', () => {
    expect(timelineDetail('RISK_FLAGS_CHANGED', { added: ['AADHAAR_UNVERIFIED'], reason: 'x' })).toEqual({ key: 'flags', added: ['AADHAAR_UNVERIFIED'], removed: [] });
    expect(timelineDetail('DOCUMENT_UPLOADED', { type: 'PAN', version: 2 })).toEqual({ key: 'document', values: { type: 'PAN', version: 2 } });
    expect(timelineDetail('NOTE_ADDED', { pinned: true, mentions: 1 })).toBeNull();
  });
});
