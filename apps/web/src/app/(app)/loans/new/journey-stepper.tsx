'use client';
// Owner: 3a track F. The one step indicator of the gold-loan journey: every step, the live one marked aria-current.
// Earlier choice steps are buttons when `onGo` is given (the choice screen); the customer and appraisal steps are not.
import { useTranslations } from 'next-intl';
import { cn } from '@mmgc/ui';
import { CHOICE_STEPS, JOURNEY_STEPS, type ChoiceStep, type JourneyStep } from './journey-model';

const isChoice = (s: JourneyStep): s is ChoiceStep => (CHOICE_STEPS as readonly string[]).includes(s);

export function JourneyStepper({ current, onGo }: { current: JourneyStep; onGo?: (s: ChoiceStep) => void }) {
  const t = useTranslations('goldLoan');
  const at = JOURNEY_STEPS.indexOf(current);
  return (
    <nav aria-label={t('stepsLabel')}>
      <ol className="flex flex-wrap gap-x-2 gap-y-1 text-sm">
        {JOURNEY_STEPS.map((s, i) => {
          const live = i === at;
          const body = (
            <>
              <span className={cn('grid size-6 shrink-0 place-items-center rounded-full text-xs tabular-nums', i <= at ? 'bg-navy text-on-navy' : 'bg-sunken text-muted')} aria-hidden>
                {i + 1}
              </span>
              <span>{t(`steps.${s}`)}</span>
              {i < at && <span className="sr-only">{t('stepDone')}</span>}
            </>
          );
          const cls = cn('inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 sm:min-h-9', live ? 'font-semibold text-ink' : i < at ? 'text-ink' : 'text-muted');
          return (
            <li key={s} aria-current={live ? 'step' : undefined}>
              {onGo && isChoice(s) && i < at ? (
                <button type="button" onClick={() => onGo(s)} className={cn(cls, 'underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent')}>{body}</button>
              ) : (
                <span className={cls}>{body}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
