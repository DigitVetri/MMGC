// Contract (controller-owned). Product owner, 1 Dec 2026: the servicing rules MMGC decided (answers 1.2–1.6) are built
// into the app, not settings. The Settings page shows each read-only, in plain words, with the date MMGC decided it.
import { getTranslations } from 'next-intl/server';
import { MMGC_DECIDED_RULES } from '@mmgc/domain';
import { decidedOnText } from './decided-rules-model';

export async function DecidedRules() {
  const t = await getTranslations('settings.decided');
  return (
    <section aria-labelledby="decided-rules-title" className="space-y-2" data-testid="decided-rules">
      <h3 id="decided-rules-title" className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <ul className="space-y-2 text-sm">
        {MMGC_DECIDED_RULES.map((r) => (
          <li key={r.key} className="rounded-lg border border-line p-3">
            <p className="text-ink">{t(`rules.${r.key}`)}</p>
            <p className="text-xs text-muted">{t('on', { date: decidedOnText(r.decidedOn) })}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
