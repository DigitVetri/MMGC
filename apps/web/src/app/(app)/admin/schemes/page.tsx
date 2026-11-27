import { Suspense } from 'react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { NotFoundError, getSetting, listConcerns } from '@mmgc/platform';
import { getScheme, listSchemes } from '@mmgc/lending';
import { formatBps, type SchemeConfig } from '@mmgc/domain';
import { Alert, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { SchemeActiveForm, SchemeForm } from './scheme-form';
import { SchemeList } from './scheme-list';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
    if (!UUID.test(sp.open)) missing = true;
    else try {
      selected = await getScheme(db, sp.open);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
      missing = true;
    }
  }
  const concernOptions = concerns.map((c) => ({ id: c.id, code: c.code }));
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
            interestMethod: s.config.interestMethod, rateBps: s.config.rateBps, maxLtvBps: s.config.maxLtvBps, version: s.version, active: s.active,
          }))}
          panelTitle={sp.open === 'new' ? t('add') : selected?.name ?? (missing ? t('notFoundTitle') : '')}
        >
          {sp.open === 'new' ? (
            <SchemeForm mode="create" concerns={concernOptions} purities={purities} />
          ) : selected ? (
            <div className="space-y-8">
              <section className="space-y-3">
                <h3 className="font-serif text-lg">{t('current')}</h3>
                <SchemeForm
                  key={selected.id}
                  formKey={selected.version}
                  mode="version" schemeId={selected.id} nextVersion={selected.version + 1} loanType={selected.loanType}
                  config={selected.config} concerns={concernOptions} purities={purities}
                />
              </section>
              <section className="space-y-2">
                <h3 className="font-serif text-lg">{t('versions')}</h3>
                <ul className="space-y-1 text-sm">
                  {selected.versions.map((v) => (
                    <li key={v.version} className="text-muted">
                      {t('versionLine', { version: v.version, name: v.createdByName ?? '—', date: format.dateTime(v.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
                      {' · '}
                      {t((v.config as SchemeConfig).interestMethod === 'MONTHLY' ? 'perMonth' : 'perYear', { rate: formatBps((v.config as SchemeConfig).rateBps) })}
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
