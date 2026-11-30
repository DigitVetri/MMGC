// Owner: T3. Serialisable shapes passed from the documents server component to its client parts.
import type { ChecklistStatus, DocumentCategory, DocumentSource, DocumentType, VerificationStatus } from '@mmgc/domain';

export interface DocView {
  id: string;
  type: DocumentType;
  category: DocumentCategory;
  version: number;
  mime: string;
  sizeBytes: number;
  originalName: string | null;
  source: DocumentSource;
  extracted: Record<string, string | null> | null;
  confidence: Record<string, number> | null;
  fieldsConfirmed: boolean;
  verificationStatus: VerificationStatus;
  verifiedByName: string | null;
  verifiedAt: string | null;
  rejectionReason: string | null;
  expiryDate: string | null;
  uploadedByName: string;
  uploadedById: string;
  uploadedAt: string;
  supersededAt: string | null;
  /** Short-lived signed links (see server/documents.ts). Null when the image is restricted and the viewer cannot reveal it. */
  viewUrl: string | null;
  downloadUrl: string | null;
  /** C1: the image shows a full Aadhaar, PAN or account number (Compliance only, with a reason). */
  restricted: boolean;
  /** Fields a person can confirm for this type (empty = none). */
  fieldNames: string[];
  /** The AI reader knows this type (only used when AI is on). */
  aiReadable: boolean;
}

export interface ChecklistItemDto {
  code: string;
  label: string;
  required: boolean;
  status: ChecklistStatus;
  hasDocument: boolean;
  markedByName: string | null;
  markedAt: string | null;
}

export interface ChecklistDto {
  requestType: string;
  label: string;
  items: ChecklistItemDto[];
  missing: string[];
  /** wa.me link with the missing required items, or null (nothing missing / no number). */
  whatsappHref: string | null;
}

export interface DocumentsPermissions {
  upload: boolean;
  verify: boolean;
  auditPack: boolean;
  /** May confirm full PAN / account numbers and run the AI reader (customers.edit or customers.create). */
  idNumbers: boolean;
  /** May open images that show full ID numbers, with a reason (kyc.reveal: Compliance). */
  revealIds: boolean;
  /** The MD allows the uploader to verify their own upload (documents.uploaderMayVerify; audited as a self-verify). */
  selfVerify: boolean;
}
