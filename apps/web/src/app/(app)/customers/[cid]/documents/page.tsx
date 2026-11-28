// Owner: T3. Full-page documents view of one customer (My-actions items for mismatches/expiry/rejections link here).
// T4 can mount the same <DocumentsTab> inside the Customer 360 tabs.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getDocumentContact } from '@mmgc/kyc';
import { PageHeader, buttonClass } from '@mmgc/ui';
import { DocumentsTab } from '@/components/documents/documents-tab';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { notFound } from 'next/navigation';
import { NotFoundError } from '@mmgc/platform';

export default async function CustomerDocumentsPage({ params }: { params: Promise<{ cid: string }> }) {
  const user = await requireUser({ permission: 'customers.view' });
  const { cid } = await params;
  const t = await getTranslations('documents');
  const contact = await getDocumentContact(getDb(), user.actor, decodeURIComponent(cid)).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={t('title')}
        subtitle={t('pageSubtitle', { name: contact.fullName, cid: contact.cid })}
        actions={<Link href={`/customers/${contact.cid}`} className={buttonClass('ghost', 'sm')}>{t('backToCustomer')}</Link>}
      />
      <DocumentsTab customer={contact.customerId} />
    </div>
  );
}
