// Owner: 3a track E. MD edits the loan agreement wording as append-only versions (English and Tamil), with a
// sample-data preview. The appraisal slip and payout receipt have a fixed layout.
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { TEMPLATE_LANGUAGES, type TemplateLanguage } from '@mmgc/domain';
import { TEMPLATE_PLACEHOLDERS_BY_KIND, listTemplateVersions } from '@mmgc/pdf';
import { Alert, Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, cn } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { TemplateEditor } from './template-editor';

type SP = Promise<{ lang?: string; from?: string }>;

export default async function TemplatesPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'templates.manage' });
  const sp = await searchParams;
  const t = await getTranslations('pdf');
  const format = await getFormatter();
  const lang: TemplateLanguage = (TEMPLATE_LANGUAGES as readonly string[]).includes(sp.lang ?? '') ? (sp.lang as TemplateLanguage) : 'en';
  const versions = await listTemplateVersions(getDb(), user.actor, 'LOAN_AGREEMENT');
  const latest = (l: TemplateLanguage) => versions.find((v) => v.language === l) ?? null;
  const current = latest(lang);
  // Decision Q4: new loans pin the latest FINAL version (this language, else English); with none, booking is refused.
  const latestFinal = (l: TemplateLanguage) => versions.find((v) => v.language === l && !v.isDraft) ?? null;
  const forNewLoans = latestFinal(lang) ?? latestFinal('en');
  // A version is loaded only into the editor of its own language (?lang=ta&from=<an English version> is ignored).
  const from = sp.from ? versions.find((v) => v.id === sp.from && v.language === lang) ?? null : null;
  const start = from ?? current ?? latest('en');
  const languageName = (l: TemplateLanguage) => t(`languages.${l}`);
  const placeholders = TEMPLATE_PLACEHOLDERS_BY_KIND.LOAN_AGREEMENT.map((name) => ({ name, description: t(`placeholders.${name}`) }));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('templatesTitle')} subtitle={t('templatesSubtitle')} />
      {forNewLoans
        ? <Alert tone="info">{t('newLoansUse', { language: languageName(lang), version: forNewLoans.version, versionLanguage: languageName(forNewLoans.language) })}</Alert>
        : <Alert tone="warn">{t('noFinalAgreement')}</Alert>}
      <Alert tone="info">{t('fixedLayouts')}</Alert>

      <Card>
        <CardHeader
          title={t('agreementTitle')}
          actions={(
            <nav aria-label={t('language')} className="flex gap-1 rounded-lg border border-line p-1">
              {TEMPLATE_LANGUAGES.map((l) => (
                <Link
                  key={l}
                  href={`/admin/templates?lang=${l}`}
                  aria-current={l === lang ? 'page' : undefined}
                  className={cn(
                    'inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium sm:min-h-8',
                    l === lang ? 'bg-navy text-on-navy' : 'text-ink hover:bg-sunken',
                  )}
                >
                  {languageName(l)}
                </Link>
              ))}
            </nav>
          )}
        />
        <CardBody className="space-y-4">
          <p className="text-sm text-muted">
            {current
              ? <>{t('currentVersion', { language: languageName(lang), version: current.version })}{' '}
                <Badge tone={current.isDraft ? 'warn' : 'ok'}>{t(current.isDraft ? 'draft' : 'final')}</Badge></>
              : t('noVersion', { language: languageName(lang) })}
          </p>
          {start && start.id !== current?.id && (
            <p className="text-sm text-muted">{t('startingFrom', { version: start.version, language: languageName(start.language) })}</p>
          )}
          <TemplateEditor
            // Not keyed on the current version: after a save the editor keeps its text and the "Saved" message.
            key={`${lang}:${from?.id ?? ''}`}
            language={lang}
            initialBody={start?.body ?? ''}
            initialDraft={start?.isDraft ?? true}
            expectedVersion={current?.version ?? 0}
            placeholders={placeholders}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t('versionsTitle')} />
        {versions.length === 0 ? (
          <EmptyState title={t('noVersions')} />
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t('versionsTitle')}>
            <table className="w-full text-sm" data-cards>
              <thead className="bg-sunken text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">{t('colVersion')}</th><th className="px-3 py-2">{t('colLanguage')}</th>
                  <th className="px-3 py-2">{t('colStatus')}</th><th className="px-3 py-2">{t('colNote')}</th>
                  <th className="px-3 py-2">{t('colSavedBy')}</th><th className="px-3 py-2">{t('colSavedAt')}</th>
                  <th className="px-3 py-2"><span className="sr-only">{t('colActions')}</span></th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id} className="border-t border-line align-top">
                    <td data-label={t('colVersion')} className="px-3 py-2 tabular-nums">{v.version}</td>
                    <td data-label={t('colLanguage')} className="px-3 py-2">{languageName(v.language)}</td>
                    <td data-label={t('colStatus')} className="px-3 py-2"><Badge tone={v.isDraft ? 'warn' : 'ok'}>{t(v.isDraft ? 'draft' : 'final')}</Badge></td>
                    <td data-label={t('colNote')} className="px-3 py-2">{v.note ?? t('none')}</td>
                    <td data-label={t('colSavedBy')} className="px-3 py-2">{v.createdByName ?? t('system')}</td>
                    <td data-label={t('colSavedAt')} className="px-3 py-2 tabular-nums">{format.dateTime(v.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                    <td className="px-3 py-2">
                      <Link
                        href={`/admin/templates?lang=${v.language}&from=${v.id}`}
                        className="inline-flex min-h-11 items-center text-accent underline underline-offset-2 sm:min-h-0"
                      >
                        {t('useVersion', { version: v.version })}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
