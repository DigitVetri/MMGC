// Stage 6 · C (Customer 360 slot): the latest calls / visits and promises, for whoever works collection. Newest first.
import { getTranslations } from 'next-intl/server';
import { formatINR } from '@mmgc/domain';
import { customerFollowUps } from '@mmgc/collection';
import { can, type Actor } from '@mmgc/platform';
import { Badge } from '@mmgc/ui';
import { getDb } from '@/server/db';

const when = (d: Date) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(d);

export async function CustomerContacts({ actor, customerId }: { actor: Actor; customerId: string }) {
  if (!can(actor, 'collection.view.own') && !can(actor, 'collection.view.all') && !can(actor, 'collection.log')) return null;
  const h = await customerFollowUps(getDb(), actor, customerId, 10);
  if (h.followUps.length === 0 && h.promises.length === 0) return null;
  const t = await getTranslations('collection');
  const tone = (s: string) => (s === 'KEPT' ? 'ok' : s === 'BROKEN' ? 'danger' : 'neutral') as 'ok' | 'danger' | 'neutral';
  return (
    <details className="rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('history.title', { count: h.followUps.length })}</summary>
      {h.promises.length > 0 && (
        <ul className="mb-2 space-y-1">
          {h.promises.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2">
              <Badge tone={tone(p.status)}>{t(`history.promise.${p.status}`)}</Badge>
              <span className="tabular-nums">{t('history.promiseLine', { amount: formatINR(p.amountPaise), due: when(p.dueAt) })}</span>
            </li>
          ))}
        </ul>
      )}
      <ul className="divide-y divide-line">
        {h.followUps.map((f) => (
          <li key={f.id} className="py-2">
            <p className="text-muted">{when(f.at)} · {t(`log.channels.${f.channel}`)} · {f.staffName ?? '—'}{f.visit ? ` · ${t('history.located')}` : ''}</p>
            <p>{t.has(`log.outcomes.${f.outcome}`) ? t(`log.outcomes.${f.outcome}` as never) : f.outcome}{f.note ? ` — ${f.note}` : ''}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}
