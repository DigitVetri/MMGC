// Owner: Stage 4 track D. Insurance policies (MD) and the daily check results (PDF §9.4 "insurance check").
import { Suspense } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { insuranceComparisonNow, insuranceOverview, type PolicyView } from '@mmgc/custody';
import { formatGrams } from '@mmgc/domain';
import { dayLabel } from '@mmgc/lending';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ComparisonTable, HistoryTable, PolicyList, type CheckRowView, type ComparisonRowView, type PolicyRowView } from './insurance-tables';
import { PolicyDocumentUpload, PolicyForm, RunCheckForm, WithdrawPolicyForm } from './policy-forms';
import { coverageLabel, heldValueText, istDayLabel, rupees, unvaluedReasonsText, type CheckT } from './_lib/insurance-view-model';

type SP = Promise<{ open?: string; sort?: string }>;

const rupeesInput = (p: bigint) => `${p / 100n}.${String(p % 100n).padStart(2, '0')}`;

export default async function Page({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'insurance.view' });
  const sp = await searchParams;
  const t = await getTranslations('insurance');
  const tc = (await getTranslations('insurance.check')) as unknown as CheckT;
  const db = getDb();
  const [o, now] = await Promise.all([insuranceOverview(db, user.actor), insuranceComparisonNow(db, user.actor)]);
  const selected = sp.open && sp.open !== 'new' ? o.policies.find((p) => p.id === sp.open) ?? null : null;
  const missing = !!sp.open && sp.open !== 'new' && !selected;

  const comparison: ComparisonRowView[] = now.rows.map((r) => ({
    key: r.key, label: coverageLabel(r.labelParts, r.label, tc), held: formatGrams(r.heldNetMg), heldValue: heldValueText(r, tc),
    unvalued: r.status === 'SETTING_NOT_SET' ? null : unvaluedReasonsText(r.unvalued, tc),
    cover: r.coverPaise === null ? null : rupees(r.coverPaise), status: r.status, earlyWarning: r.earlyWarning,
    coveredUntil: r.coveredUntil ? dayLabel(r.coveredUntil) : null, policies: r.policyNos.join(', '),
  }));
  const history: CheckRowView[] = o.history.map((c) => ({
    id: c.id, date: dayLabel(c.checkDate), trigger: c.trigger, triggerRef: c.triggerRef, label: coverageLabel(c.labelParts, c.label, tc), held: formatGrams(c.heldNetMg),
    heldValue: heldValueText(c, tc), unvalued: c.status === 'SETTING_NOT_SET' ? null : unvaluedReasonsText(c.unvalued, tc),
    cover: c.coverPaise === null ? null : rupees(c.coverPaise),
    status: c.status, earlyWarning: c.earlyWarning,
  }));
  const policies: PolicyRowView[] = o.policies.map((p) => ({
    id: p.id, insurer: p.insurer, policyNo: p.policyNo, cover: rupees(p.coverPaise), scope: p.scope,
    covers: p.scope === 'LOCATIONS' ? p.locationLabels.join(', ') : p.branchName ?? t('policies.scopeAll'),
    validity: `${dayLabel(p.validFrom)} – ${dayLabel(p.validTo)}`, status: p.status, hasFile: p.hasFile,
  }));
  const newHref = `/custody/insurance?${new URLSearchParams({ ...(sp.sort ? { sort: sp.sort } : {}), open: 'new' })}`;
  const panelTitle = sp.open === 'new' ? t('policies.addTitle') : selected ? selected.policyNo : missing ? t('policies.notFound') : '';

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={o.canManage ? <Link href={newHref} scroll={false} className={buttonClass()}>{t('policies.add')}</Link> : undefined}
      />
      <Card>
        <CardHeader title={t('check.title')} actions={o.canManage ? <RunCheckForm /> : undefined} />
        <CardBody className="space-y-3">
          {now.setting !== 'SET' && (
            <Alert tone="warn">
              {t('check.settingNotSet')} {o.canManage && <Link href="/admin/settings" className="underline">{t('settings.title')}</Link>}
            </Alert>
          )}
          <p className="text-sm text-muted">{o.latestDate ? t('check.ranOn', { date: dayLabel(o.latestDate) }) : t('check.never')}</p>
          <ComparisonTable rows={comparison} />
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('policies.title')} />
        <CardBody>
          <Suspense>
            <PolicyList rows={policies} panelTitle={panelTitle}>
              {sp.open === 'new' && o.canManage ? <PolicyForm key="new" policy={null} locations={o.locations} branches={o.branches} />
                : selected ? <PolicyDetail key={selected.id} policy={selected} canManage={o.canManage} locations={o.locations} branches={o.branches} />
                  : missing || sp.open === 'new' ? <Alert tone="danger">{t('policies.notFound')}</Alert> : null}
            </PolicyList>
          </Suspense>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t('check.historyTitle')} />
        <CardBody>
          <HistoryTable rows={history} />
        </CardBody>
      </Card>
    </div>
  );
}

async function PolicyDetail({ policy: p, canManage, locations, branches }: {
  policy: PolicyView; canManage: boolean; locations: { id: string; branchId: string; label: string }[]; branches: { id: string; name: string }[];
}) {
  const t = await getTranslations('insurance.policies');
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted">{t('insurer')}</dt><dd>{p.insurer}</dd>
        <dt className="text-muted">{t('coverLabel')}</dt><dd className="tabular-nums">{rupees(p.coverPaise)}</dd>
        <dt className="text-muted">{t('scope')}</dt><dd>{t(`scopes.${p.scope}`)}</dd>
        <dt className="text-muted">{t('branch')}</dt><dd>{p.branchName ?? t('allBranches')}</dd>
        {p.scope === 'LOCATIONS' && <><dt className="text-muted">{t('lockers')}</dt><dd>{p.locationLabels.join(', ')}</dd></>}
        <dt className="text-muted">{t('validity')}</dt><dd>{dayLabel(p.validFrom)} – {dayLabel(p.validTo)}</dd>
        <dt className="text-muted">{t('status')}</dt><dd><Badge tone={p.status === 'ACTIVE' ? 'ok' : 'neutral'}>{t(`statuses.${p.status}`)}</Badge></dd>
        {p.createdByName && <><dt className="text-muted">{t('createdBy')}</dt><dd>{p.createdByName}</dd></>}
      </dl>
      {p.replacesPolicyId && <p className="text-xs text-muted">{t('replaces')}</p>}
      {p.status === 'WITHDRAWN' && p.withdrawnAt && (
        <Alert tone="info">{t('withdrawnBy', { date: istDayLabel(p.withdrawnAt), reason: p.withdrawReason ?? '' })}</Alert>
      )}
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">{t('document')}</h3>
        {p.hasFile
          ? <a href={`/custody/insurance/${p.id}/file`} className={buttonClass('secondary', 'sm')} target="_blank" rel="noopener">{t('openDocument')}</a>
          : canManage && p.status === 'ACTIVE' ? <PolicyDocumentUpload policyId={p.id} /> : <p className="text-sm text-muted">{t('noDocument')}</p>}
      </section>
      {canManage && p.status === 'ACTIVE' && (
        <>
          <section className="space-y-2 border-t border-line pt-4">
            <h3 className="text-sm font-semibold">{t('edit')}</h3>
            <PolicyForm
              policy={{
                id: p.id, insurer: p.insurer, policyNo: p.policyNo, cover: rupeesInput(p.coverPaise), scope: p.scope, branchId: p.branchId,
                locationIds: p.locationIds ?? [], validFrom: p.validFrom, validTo: p.validTo,
              }}
              locations={locations}
              branches={branches}
            />
          </section>
          <section className="space-y-2 border-t border-line pt-4">
            <h3 className="text-sm font-semibold">{t('withdraw')}</h3>
            <WithdrawPolicyForm policyId={p.id} />
          </section>
        </>
      )}
    </div>
  );
}
