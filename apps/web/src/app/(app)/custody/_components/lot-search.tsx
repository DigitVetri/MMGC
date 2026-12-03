'use client';
// Owner: Stage 4 track A. Find a lot: lot no., loan sub-head, CID or customer name — sent in a POST body (server
// action), never in a URL. Results as cards (phone-first), each linking to the lot page or to "hand over this lot".
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { FoundLot } from '@mmgc/custody';
import { Alert, Badge, Button, Field, Input } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { findLotsAction } from './actions';
import { grams } from './format';

export function LotSearch({ linkTo }: { linkTo: 'lot' | 'handover' }) {
  const t = useTranslations('custody');
  const { state, pending, onSubmit } = useFormAction(findLotsAction, IDLE as ActionState<FoundLot[]>);
  const lots = state.status === 'ok' ? state.data ?? [] : null;
  const href = (id: string) => (linkTo === 'lot' ? `/custody/lots/${id}` : `/custody/handovers/new?lot=${id}`);
  return (
    <div className="space-y-4">
      <form method="post" onSubmit={onSubmit} role="search" className="flex flex-wrap items-end gap-2">
        <Field label={t('search.label')} htmlFor="lot-query" className="min-w-0 flex-1">
          <Input id="lot-query" name="query" autoComplete="off" maxLength={80} />
        </Field>
        <Button type="submit" disabled={pending} aria-busy={pending}>{t('search.submit')}</Button>
      </form>
      {state.status === 'error' && <Alert tone="danger">{[state.message, ...Object.values(state.fieldErrors ?? {})].filter((m, i, a) => a.indexOf(m) === i).join(' ')}</Alert>}
      {lots && (
        <div aria-live="polite" className="space-y-2">
          <p className="text-sm text-muted">{lots.length ? t('search.results', { count: lots.length }) : t('search.none')}</p>
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {lots.map((l) => (
              <li key={l.id}>
                <Link href={href(l.id)} className="block min-h-11 rounded-xl border border-line bg-surface p-3 hover:bg-sunken focus-visible:outline-2 focus-visible:outline-accent">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium tabular-nums">{l.lotNo}</span>
                    {l.frozen && <Badge tone="danger">{t('status.frozen')}</Badge>}
                    <Badge>{t(`status.${l.status}`)}</Badge>
                  </span>
                  <span className="mt-1 block text-sm text-muted">
                    {l.location === 'STAFF' ? t('place.withPerson', { name: l.holderName ?? '' }) : l.locationName ?? t(`place.${l.location}`)}
                    {' · '}<span className="tabular-nums">{grams(l.referenceGrossMg)}</span>
                  </span>
                  {(l.loanSubHead || l.customerCid) && (
                    <span className="mt-1 block text-xs tabular-nums text-muted">
                      {[l.loanSubHead, l.customerCid ? t('search.customer', { cid: l.customerCid }) : null].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
