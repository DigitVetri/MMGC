// Owner: T4 (slot) / T3 (content). The Customer 360 "Documents" tab is T3's <DocumentsTab>: it does its own
// branch-scoped reads (getDocumentContact, listCustomerDocuments, getCustomerChecklist) and permission checks.
import { DocumentsTab } from '@/components/documents/documents-tab';

export interface DocumentsSlotProps {
  customerId: string;
  cid: string;
  canUpload: boolean;
  canVerify: boolean;
  canAuditPack: boolean;
  /** Level of the 360 tab heading: 2 on the full page, 3 inside the side panel. */
  headingLevel: 2 | 3;
}

export async function DocumentsSlot({ customerId, headingLevel }: DocumentsSlotProps) {
  // The documents' own sections sit one level below the tab heading.
  return <DocumentsTab customer={customerId} headingLevel={headingLevel === 2 ? 3 : 4} />;
}
