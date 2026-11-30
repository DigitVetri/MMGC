// The safe part of a timeline event's summary, as a structured detail line (labels come from messages).
// Summaries are masked when written; this still shows only known, non-personal parts.
import { DOCUMENT_TYPES, KYC_KINDS, RISK_FLAGS, type CustomerEventKind, type DocumentType, type KycKind, type RiskFlag } from '@mmgc/domain';

/**
 * Field names that EDITED / PHONE_CHANGED summaries carry. T2's audit snapshot renames the Aadhaar ones so the
 * redaction (which masks any key containing "aadhaar") keeps them readable: nameOnId = aadhaar_name,
 * idLast4 = aadhaar_last4, qrStatus = aadhaar_qr_status.
 */
export const TIMELINE_FIELD_KEYS = [
  'fullName', 'nickname', 'nameOnId', 'careOf', 'dob', 'gender', 'address', 'pincode', 'idLast4', 'qrStatus',
  'preferredLanguage', 'referralPartnerId', 'marketingOptIn', 'riskFlags', 'phone', 'label', 'isPrimary', 'whatsapp', 'aadhaarMatch',
] as const;
export type TimelineFieldKey = (typeof TIMELINE_FIELD_KEYS)[number];

export type TimelineDetail =
  | { key: 'fields'; fields: TimelineFieldKey[] }
  | { key: 'imported'; values: { loans: number; sheet: string; row: number } }
  | { key: 'kyc'; values: { kind: KycKind; last4: string } }
  | { key: 'flags'; added: RiskFlag[]; removed: RiskFlag[] }
  | { key: 'document'; values: { type: DocumentType; version: number } };

const isIn = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const flags = (v: unknown): RiskFlag[] => (Array.isArray(v) ? v.filter((f): f is RiskFlag => isIn(RISK_FLAGS, f)) : []);

export function timelineDetail(kind: CustomerEventKind, summary: Record<string, unknown> | null | undefined): TimelineDetail | null {
  const s = summary ?? {};
  switch (kind) {
    case 'EDITED':
    case 'PHONE_CHANGED': {
      if (!Array.isArray(s.fields)) return null;
      const fields = s.fields.filter((f): f is TimelineFieldKey => isIn(TIMELINE_FIELD_KEYS, f));
      return fields.length ? { key: 'fields', fields } : null;
    }
    case 'IMPORTED':
      return typeof s.loans === 'number' && typeof s.sheet === 'string' && typeof s.row === 'number'
        ? { key: 'imported', values: { loans: s.loans, sheet: s.sheet, row: s.row } }
        : null;
    case 'KYC_STORED':
    case 'KYC_REVEALED':
      return isIn(KYC_KINDS, s.kind) && typeof s.last4 === 'string' && /^\d{4}$|^[A-Z0-9]{4}$/.test(s.last4)
        ? { key: 'kyc', values: { kind: s.kind, last4: s.last4 } }
        : null;
    case 'RISK_FLAGS_CHANGED': {
      const added = flags(s.added);
      const removed = flags(s.removed);
      return added.length || removed.length ? { key: 'flags', added, removed } : null;
    }
    case 'DOCUMENT_UPLOADED':
    case 'DOCUMENT_VERIFIED':
    case 'DOCUMENT_REJECTED':
    case 'DOCUMENT_SUPERSEDED':
      return isIn(DOCUMENT_TYPES, s.type) && typeof s.version === 'number' ? { key: 'document', values: { type: s.type, version: s.version } } : null;
    default:
      return null;
  }
}
