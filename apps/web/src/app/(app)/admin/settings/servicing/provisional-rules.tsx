// Contract (controller-owned). The servicing rules answered provisionally on 1 Dec 2026 (question sheet 1.2–1.6 — the
// product owner's answers, NOT MMGC's; MMGC has still to confirm them) are built into the app, not settings. The Settings
// page shows each read-only, in plain words, marked provisional with the date it was set.
import { getTranslations } from 'next-intl/server';
import { PROVISIONAL_SERVICING_RULES } from '@mmgc/domain';
import { setOnText } from './provisional-rules-model';

export async function ProvisionalRules() {
  const t = await getTranslations('settings.provisional');
  return (
    <section aria-labelledby="provisional-rules-title" className="space-y-2" data-testid="provisional-rules">
      <h3 id="provisional-rules-title" className="font-semibold">{t('title')}</h3>
      <p className="text-sm text-muted">{t('desc')}</p>
      <ul className="space-y-2 text-sm">
        {PROVISIONAL_SERVICING_RULES.map((r) => (
          <li key={r.key} className="rounded-lg border border-line p-3">
            <p className="text-ink">{t(`rules.${r.key}`)}</p>
            <p className="text-xs text-muted">{t('on', { date: setOnText(r.setOn) })}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
