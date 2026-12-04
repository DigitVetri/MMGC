// Stage 10 · B: /compliance/mismatches — customers whose documents disagree; open the documents, then clear with a reason.
import { getTranslations } from 'next-intl/server';
import { mismatchQueue } from '@mmgc/kyc';
import { PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ClearMismatchForm } from './forms';

export const dynamic = 'force-dynamic';

export default async function MismatchesPage() {
  const user = await requireUser({ permission: 'documents.verify' });
  const t = await getTranslations('ai.checks');
  const list = await mismatchQueue(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title={t('mismatchesTitle')} subtitle={t('mismatchesSubtitle')} />
      {list.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : (
        <ul className="space-y-3">
          {list.map((m) => (
            <li key={m.customerId} className="space-y-2 rounded-xl border border-line bg-surface p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <a className="font-semibold underline" href={`/customers/${m.cid}/documents`}>{m.cid} · {m.name}</a>
                <span className="text-warn">{m.codes.join(' · ')}</span>
              </div>
              <ClearMismatchForm customerId={m.customerId} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
