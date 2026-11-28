// Owner: T1. /aadhaar/scan — check an Aadhaar Secure QR on its own (no customer is created). Also the E2E page for the
// scanner component that the registration wizard embeds.
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@mmgc/ui';
import { requireUser } from '@/server/session';
import { ScanTool } from './scan-tool';

export default async function Page() {
  await requireUser({ permission: 'customers.create' });
  const t = await getTranslations('aadhaar');
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('scanTitle')} subtitle={t('scanSubtitle')} />
      <ScanTool />
    </div>
  );
}
