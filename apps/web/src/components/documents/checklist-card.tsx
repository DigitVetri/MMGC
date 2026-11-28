'use client';
// Owner: T3. Document checklist: each item "with us / with customer / not marked" with who and when.
import { useFormatter, useTranslations } from 'next-intl';
import { CHECKLIST_STATUSES } from '@mmgc/domain';
import { Alert, Badge, Button, Card, buttonClass } from '@mmgc/ui';
import { useFormAction } from '@/components/use-form-action';
import { IDLE, type ActionState } from '@/lib/action-state';
import { markChecklistAction, recordDocumentsRequestedAction } from './actions';
import type { ChecklistDto, ChecklistItemDto } from './types';
import { DocHeading } from './heading';

function ChecklistRow({ customerId, requestType, item, canMark }: { customerId: string; requestType: string; item: ChecklistItemDto; canMark: boolean }) {
  const t = useTranslations('documents.checklist');
  const format = useFormatter();
  const { state, pending, onSubmit } = useFormAction(markChecklistAction, IDLE as ActionState);
  const name = `cl-${requestType}-${item.code}`;
  return (
    <li className="px-4 py-3">
      {/* Explicit Save (no submit on change), so arrow keys move between options and focus stays on Save after it (M-11). */}
      <form method="post" onSubmit={onSubmit} aria-busy={pending}>
        <input type="hidden" name="customerId" value={customerId} />
        <input type="hidden" name="requestType" value={requestType} />
        <input type="hidden" name="itemCode" value={item.code} />
        <fieldset className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between" disabled={!canMark}>
          <legend className="sr-only">{t('statusLegend', { item: item.label })}</legend>
          <div className="min-w-0">
            <p className="font-medium text-ink">{item.label}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge tone={item.required ? 'navy' : 'neutral'}>{item.required ? t('required') : t('optional')}</Badge>
              {item.hasDocument && <Badge tone="ok">{t('onFile')}</Badge>}
              {item.markedAt && item.markedByName && (
                <span className="text-xs text-muted">
                  {t('marked', { name: item.markedByName, when: format.dateTime(new Date(item.markedAt), { dateStyle: 'medium', timeStyle: 'short' }) })}
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* key: after a save or refresh the radios show the saved status again. Only the radio group remounts, so focus on
                Save (outside it) is kept, and nothing submits on change. */}
            <div key={`${item.status}:${item.markedAt ?? ''}`} className="contents">
            {CHECKLIST_STATUSES.map((s) => (
              <label
                key={s}
                className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-line px-3 text-sm has-[:checked]:border-navy has-[:checked]:bg-navy-soft has-[:checked]:font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent sm:min-h-9"
              >
                <input
                  type="radio"
                  name="status"
                  value={s}
                  defaultChecked={item.status === s}
                  className="accent-[var(--color-navy)]"
                  data-testid={`${name}-${s}`}
                />
                {t(s)}
              </label>
            ))}
            </div>
            {canMark && (
              <Button type="submit" size="sm" aria-busy={pending}>
                {t('save')}{' '}<span className="sr-only">{item.label}</span>
              </Button>
            )}
          </div>
        </fieldset>
        {state.status === 'error' && <div className="mt-2"><Alert tone="danger">{state.message}</Alert></div>}
        {state.status === 'ok' && <p role="status" className="mt-1 text-xs text-ok">{state.message}</p>}
      </form>
    </li>
  );
}

export function ChecklistCard({ customerId, checklist, canMark }: { customerId: string; checklist: ChecklistDto; canMark: boolean }) {
  const t = useTranslations('documents.checklist');
  return (
    <Card aria-labelledby={`checklist-${checklist.requestType}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <DocHeading id={`checklist-${checklist.requestType}`} className="font-serif text-lg text-ink">{t('title', { label: checklist.label })}</DocHeading>
        {checklist.whatsappHref && (
          <a
            href={checklist.whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('whatsappLabel')}
            className={buttonClass('secondary', 'sm')}
            onClick={() => {
              // Record the request on the customer's timeline; the link opens WhatsApp either way.
              const fd = new FormData();
              fd.set('customerId', customerId);
              fd.set('requestType', checklist.requestType);
              for (const m of checklist.missing) fd.append('item', m);
              void recordDocumentsRequestedAction(fd).catch(() => undefined);
            }}
          >
            {t('whatsapp')}
          </a>
        )}
      </div>
      <div className="border-b border-line px-4 py-2 text-sm text-muted">
        {checklist.missing.length === 0 ? t('allHere') : (
          <>
            {t('missing', { items: checklist.missing.join(', ') })}
            {!checklist.whatsappHref && <> {t('noPhone')}</>}
          </>
        )}
      </div>
      <ul className="divide-y divide-line">
        {checklist.items.map((i) => (
          <ChecklistRow key={i.code} customerId={customerId} requestType={checklist.requestType} item={i} canMark={canMark} />
        ))}
      </ul>
    </Card>
  );
}
