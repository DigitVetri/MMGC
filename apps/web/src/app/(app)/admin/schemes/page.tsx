import { Suspense } from 'react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { NotFoundError, getSetting, listConcerns } from '@mmgc/platform';
import { getScheme, listSchemes } from '@mmgc/lending';
import { formatBps, isBookableSchemeConfig, isUuid, todayIST } from '@mmgc/domain';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { SchemeActiveForm, SchemeForm } from './scheme-form';
import { SchemeList } from './scheme-list';

type SP = Promise<{ open?: string; sort?: string }>;

export default async function SchemesPage({ searchParams }: { searchParams: SP }) {
  await requireUser({ permission: 'schemes.manage' });
  const sp = await searchParams;
  const t = await getTranslations('schemes');
  const format = await getFormatter();
  const db = getDb();
  const [schemes, concerns, purities] = await Promise.all([listSchemes(db), listConcerns(db, { activeOnly: true }), getSetting(db, 'gold.purities')]);
  let selected: Awaited<ReturnType<typeof getScheme>> | null = null;
  let missing = false;
  if (sp.open && sp.open !== 'new') {
    if (!isUuid(sp.open)) missing = true;
    else try {
      selected = await getScheme(db, sp.open);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
      missing = true;
    }
  }
  const concernOptions = concerns.map((c) => ({ id: c.id, code: c.code }));
  const today = todayIST();
  return (
    <div className="space-y-4">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={<Link href="/admin/schemes?open=new" scroll={false} className={buttonClass()}>{t('add')}</Link>}
      />
      <Suspense>
        <SchemeList
          rows={schemes.map((s) => ({
            id: s.id, code: s.code, name: s.name, concernCode: s.concernCode, loanType: s.loanType,
            // Track E: a non-gold scheme shows its EMI rate (per year / month) and "upgrade" until its EMI settings are saved.
            interestBasis: s.emi ? (s.emi.rateBasis === 'REDUCING_PER_MONTH' ? 'MONTHLY_RATE' : 'ANNUAL_RATE') : s.config?.config.interestBasis ?? null,
            rateBps: s.emi?.rateBps ?? s.config?.config.rateBps ?? null,
            maxLtvBps: s.config?.config.maxLtvBps ?? null, version: s.version, active: s.active,
            needsUpgrade: s.emiNeeded || (s.config !== null && !isBookableSchemeConfig(s.config)), unreadable: s.config === null && s.emi === null && !s.emiNeeded,
          }))}
          panelTitle={sp.open === 'new' ? t('add') : selected?.name ?? (missing ? t('notFoundTitle') : '')}
        >
          {sp.open === 'new' ? (
            <SchemeForm mode="create" concerns={concernOptions} purities={purities} today={today} />
          ) : selected ? (
            <div className="space-y-8">
              <section className="space-y-3">
                <h3 className="font-serif text-lg">{t('current')}</h3>
                <SchemeForm
                  key={selected.id}
                  formKey={selected.version}
                  mode="version" schemeId={selected.id} nextVersion={selected.version + 1} loanType={selected.loanType}
                  config={selected.config} configError={selected.configError} concerns={concernOptions} purities={purities} today={today}
                  emi={selected.emi} emiNeeded={selected.emiNeeded}
                />
              </section>
              <section className="space-y-2">
                <h3 className="font-serif text-lg">{t('versions')}</h3>
                <ul className="space-y-1 text-sm">
                  {selected.versions.map((v) => (
                    <li key={v.version} className="text-muted">
                      {t('versionLine', { version: v.version, name: v.createdByName ?? '—', date: format.dateTime(v.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
                      {' · '}
                      {v.emi
                        ? t(v.emi.rateBasis === 'REDUCING_PER_MONTH' ? 'perMonth' : 'perYear', { rate: formatBps(v.emi.rateBps) })
                        : v.config
                          ? t(v.config.config.interestBasis === 'MONTHLY_RATE' ? 'perMonth' : 'perYear', { rate: formatBps(v.config.config.rateBps) })
                          : t('unreadableBadge')}
                      {(v.emiNeeded || (v.config && !isBookableSchemeConfig(v.config))) && ` · ${t('upgradeBadge')}`}
                    </li>
                  ))}
                </ul>
              </section>
              <SchemeActiveForm key={selected.id} schemeId={selected.id} active={selected.active} />
            </div>
          ) : missing ? (
            <Alert tone="danger">{t('notFound')}</Alert>
          ) : null}
        </SchemeList>
      </Suspense>
    </div>
  );
}
