// Owner: Stage 4 track C. The runner home (phone-first): lots I carry, to receive, deliver, checkpoints, sync status.
// The server reads the runner's field work (fieldWork: no customer data); the client keeps it and the queued steps on
// the phone (IndexedDB) and the service worker keeps this page, so it also opens without a signal.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { fieldWork } from '@mmgc/custody';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { toSnapshot } from './_lib/snapshot';
import { FieldApp } from './_components/field-app';
import { TakeoverCollectionCard } from './_components/takeover-collection-card';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const user = await requireUser({ permission: 'custody.view' });
  const t = await getTranslations('field');
  if (!user.roles.includes('FIELD_RUNNER')) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <Alert tone="info">{t('notRunner')}</Alert>
        <Link href="/custody" className={buttonClass('secondary')}>{t('openCustody')}</Link>
      </div>
    );
  }
  const work = await fieldWork(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <FieldApp initial={toSnapshot(work)} hasDevice={Boolean(user.actor.deviceId)} />
      {/* Stage 5 (C): collect gold from another lender. */}
      <TakeoverCollectionCard actor={user.actor} />
    </div>
  );
}
