// Owner: T3. The Customer 360 "Documents" tab: checklist, documents with versions, verification, AI reading.
// Mount it anywhere under /customers/[cid] as <DocumentsTab customer={cid} /> (server component). `headingLevel` is the
// level of its top section headings: 2 on its own page, 3 in the Customer 360 page, 4 in the customers side panel.
import { getTranslations } from 'next-intl/server';
import { getAiProvider } from '@mmgc/ai';
import { isRestrictedDocumentType, todayIST } from '@mmgc/domain';
import {
  AI_SCHEMA_FOR_TYPE, documentFieldNames, getCustomerChecklist, getDocumentContact, listChecklistTemplates, listCustomerDocuments,
  listDocumentMismatches, missingChecklistLabels, whatsAppLink, type DocumentRow,
} from '@mmgc/kyc';
import { can, getSetting } from '@mmgc/platform';
import { Alert } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { documentFileUrl } from '@/server/documents';
import { requireUser } from '@/server/session';
import { ChecklistCard } from './checklist-card';
import { DocumentsList } from './documents-list';
import { DocHeadingLevel, type DocHeadingBase } from './heading';
import type { ChecklistDto, DocView } from './types';

export async function DocumentsTab({ customer, headingLevel = 2 }: { customer: string; headingLevel?: DocHeadingBase }) {
  const user = await requireUser({ permission: 'customers.view' });
  const t = await getTranslations('documents');
  const db = getDb();
  const contact = await getDocumentContact(db, user.actor, customer);
  const [all, templates, mismatches, uploaderMayVerify] = await Promise.all([
    listCustomerDocuments(db, user.actor, contact.customerId, { includeSuperseded: true }),
    listChecklistTemplates(db),
    listDocumentMismatches(db, user.actor, contact.customerId),
    getSetting(db, 'documents.uploaderMayVerify'),
  ]);
  const checklists: ChecklistDto[] = await Promise.all(templates.map(async (tpl) => {
    const v = await getCustomerChecklist(db, user.actor, contact.customerId, tpl.requestType);
    const missing = missingChecklistLabels(v);
    let whatsappHref: string | null = null;
    if (missing.length && contact.whatsappPhone) {
      // Message text from messages in the customer's language; item names are the checklist template labels.
      const text = t(contact.preferredLanguage === 'en' ? 'whatsappText.en' : 'whatsappText.ta', { items: missing.join(', ') });
      try { whatsappHref = whatsAppLink(contact.whatsappPhone, text); } catch { whatsappHref = null; }
    }
    return {
      requestType: v.requestType, label: v.label, missing, whatsappHref,
      items: v.items.map((i) => ({
        code: i.code, label: i.label, required: i.required, status: i.status, hasDocument: i.hasDocument,
        markedByName: i.markedByName, markedAt: i.markedAt?.toISOString() ?? null,
      })),
    };
  }));
  const revealIds = can(user.roles, 'kyc.reveal');
  const view = (d: DocumentRow): DocView => {
    const restricted = isRestrictedDocumentType(d.type);
    // C1: no link at all for an image this person can never open (the file route refuses it too).
    const linked = !restricted || revealIds;
    return {
      id: d.id, type: d.type, category: d.category, version: d.version, mime: d.mime, sizeBytes: d.sizeBytes, originalName: d.originalName,
      source: d.source, extracted: d.extracted, confidence: d.confidence, fieldsConfirmed: d.fieldsConfirmed,
      verificationStatus: d.verificationStatus, verifiedByName: d.verifiedByName, verifiedAt: d.verifiedAt?.toISOString() ?? null,
      rejectionReason: d.rejectionReason, expiryDate: d.expiryDate, uploadedByName: d.uploadedByName, uploadedAt: d.uploadedAt.toISOString(),
      supersededAt: d.supersededAt?.toISOString() ?? null,
      uploadedById: d.uploadedById,
      viewUrl: linked ? documentFileUrl(d.id, user.actor.staffId, { inline: true }) : null,
      downloadUrl: linked ? documentFileUrl(d.id, user.actor.staffId, { download: true }) : null,
      restricted,
      fieldNames: [...documentFieldNames(d.type)], aiReadable: Boolean(AI_SCHEMA_FOR_TYPE[d.type]),
    };
  };
  const current = all.filter((d) => !d.supersededAt).map(view);
  const history = all.filter((d) => d.supersededAt).map(view);
  const perms = {
    upload: can(user.roles, 'documents.upload'),
    verify: can(user.roles, 'documents.verify'),
    auditPack: can(user.roles, 'documents.auditPack'),
    // Full PAN / account numbers go to the KYC vault, which needs customers.edit (or create); so does the AI reader.
    idNumbers: can(user.roles, 'customers.edit') || can(user.roles, 'customers.create'),
    revealIds,
    selfVerify: uploaderMayVerify === true,
  };
  return (
    <DocHeadingLevel base={headingLevel}>
      <div className="space-y-6">
        {mismatches.length > 0 && (
          <Alert tone="warn">
            <p className="font-medium">{t('mismatch.title')}</p>
            <p>{t('mismatch.body')}</p>
            <ul className="mt-1 list-disc pl-5">
              {mismatches.map((m) => {
                const [what, type] = m.split(':') as ['NAME' | 'DOB', string];
                return <li key={m}>{t(`mismatch.${what}`, { type: t(`types.${type}` as 'types.PAN') })}</li>;
              })}
            </ul>
          </Alert>
        )}
        {checklists.map((c) => (
          <ChecklistCard key={c.requestType} customerId={contact.customerId} checklist={c} canMark={perms.upload} />
        ))}
        <DocumentsList
          customerId={contact.customerId}
          current={current}
          history={history}
          perms={perms}
          aiOn={getAiProvider(db) !== null}
          aadhaarQrVerified={contact.aadhaarQrStatus === 'VERIFIED'}
          currentStaffId={user.actor.staffId}
          today={todayIST()}
        />
      </div>
    </DocHeadingLevel>
  );
}
