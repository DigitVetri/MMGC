// Owner: T4 (slot) / T3 (content). Placeholder until T3's documents tab merges.
//
// Prop contract for T3's component (T7 swaps the body of DocumentsSlot for it):
//   <CustomerDocumentsTab customerId cid canUpload canVerify canAuditPack headingLevel />
// - customerId: customers.id (uuid); cid: 'CID0187' (for links); can*: the actor's permissions for this customer's branch
//   (documents.upload / documents.verify / documents.auditPack); headingLevel: 2 on the full page, 3 inside the side panel.
// It must be a React Server Component (or a client component taking only serialisable props) and do its own
// branch-scoped reads (listCustomerDocuments, getCustomerChecklist).
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@mmgc/ui';

export interface DocumentsSlotProps {
  customerId: string;
  cid: string;
  canUpload: boolean;
  canVerify: boolean;
  canAuditPack: boolean;
  headingLevel: 2 | 3;
}

export async function DocumentsSlot(_props: DocumentsSlotProps) {
  const t = await getTranslations('customer360.documentsSlot');
  return (
    <div className="rounded-xl border border-dashed border-line">
      <EmptyState title={t('title')} body={t('body')} />
    </div>
  );
}
