// Stage 8 · E: /compliance/flags — repeated cash just under the limit (amounts and dates only); Compliance decides with a
// reason. Seen by Compliance and the MDs only.
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { listComplianceFlags } from '@mmgc/ledger';
import { can } from '@mmgc/platform';
import { Badge, PageHeader } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { DecideFlagForm } from './forms';

export const dynamic = 'force-dynamic';
const TONE = { OPEN: 'warn', CLEARED: 'ok', CONFIRMED: 'danger' } as const;

export default async function FlagsPage() {
  const user = await requireUser({ permission: 'compliance.flags.view' });
  const t = await getTranslations('compliance');
  const rows = await listComplianceFlags(getDb(), user.actor);
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {rows.length === 0 && <p className="text-sm text-muted">{t('none')}</p>}
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
        {rows.map((f) => (
          <li key={f.id} className="space-y-2 p-3">
            <p className="flex flex-wrap items-center justify-between gap-2">
              <span><span className="font-medium">{t(`kind.${f.kind}`)}</span> · <Link className="underline" href={`/customers/${f.cid}`}>{f.customer} ({f.cid})</Link></span>
              <Badge tone={TONE[f.status as keyof typeof TONE]}>{t(`status.${f.status}`)}</Badge>
            </p>
            <p className="text-xs">{f.evidence.map((e) => `${e.date}: ${formatINR(BigInt(e.amountPaise))}`).join(' · ')}</p>
            {f.reason && <p className="text-xs text-muted">{t('decidedBy', { name: f.decided_by ?? '', reason: f.reason })}</p>}
            {f.status === 'OPEN' && can(user.actor, 'compliance.flags.decide') && <DecideFlagForm flagId={f.id} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
