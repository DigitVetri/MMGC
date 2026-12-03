// Owner: 3b track F. Policies: list, editor per type, versions, pause (PDF §12; spec §2.8). MD only (policies.manage;
// MFA as for every MD screen). MMGC starts with no policies.
import { getFormatter, getTranslations } from 'next-intl/server';
import { formatBps, formatINR, type PolicyConditions } from '@mmgc/domain';
import { can } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { listPolicies, listPolicyVersions } from '@mmgc/workflow';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { PolicyEditor, PolicyStatusForm } from './policy-editor';
import { fieldsFromConditions, type EditablePolicyType } from './policy-form-model';

export default async function Page() {
  const user = await requireUser({ permission: 'policies.manage' });
  const t = await getTranslations('policies');
  const format = await getFormatter();
  const db = getDb();
  const rows = await listPolicies(db, user.actor);
  const versions = new Map(await Promise.all(rows.map(async (p) => [p.id, await listPolicyVersions(db, user.actor, p.id)] as const)));
  const when = (d: Date) => format.dateTime(d, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
  const describe = (c: PolicyConditions): string => {
    switch (c.type) {
      case 'TOP_UP': return t('summary.TOP_UP', { months: c.noOverdueMonths, ltv: formatBps(c.maxLtvAfterBps), amount: formatINR(BigInt(c.maxAmountPaise)) });
      case 'RENEWAL': return t('summary.RENEWAL', { months: c.cleanHistoryMonths, ltv: formatBps(c.maxLtvBps) });
      case 'REPEAT_CUSTOMER_GOLD_LOAN': return t('summary.REPEAT_CUSTOMER_GOLD_LOAN', { loans: c.minClosedLoans, amount: formatINR(BigInt(c.maxAmountPaise)), ltv: formatBps(c.maxLtvBps) });
      case 'INTEREST_UPI_POSTING': return t('summary.INTEREST_UPI_POSTING');
    }
  };
  const canPause = can(user.actor, 'policies.pause');

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Alert tone="info">{t('safeguards')}</Alert>
      {rows.length === 0 ? (
        <Card><CardBody><p className="text-sm">{t('none')}</p></CardBody></Card>
      ) : (
        <section aria-labelledby="policies-list" className="space-y-4">
          <h2 id="policies-list" className="text-lg font-semibold">{t('list.title')}</h2>
          {rows.map((p) => (
            <Card key={p.id}>
              <CardHeader title={`${p.code} · ${t(`types.${p.type}`)}`} />
              <CardBody className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge tone={p.status === 'ACTIVE' ? 'ok' : 'warn'}>{t(`status.${p.status}`)}</Badge>
                  <span>{t('list.versionLabel', { version: p.version })}</span>
                  <span className="text-muted">{t('list.changedBy', { name: p.changedByName ?? '—', date: when(p.changedAt) })}</span>
                </div>
                <p className="text-sm"><span className="font-medium">{t('list.conditions')}:</span> {describe(p.conditions)}</p>
                <p className="text-xs text-muted">{t(`typeHelp.${p.type}`)}</p>
                {canPause && <PolicyStatusForm policyId={p.id} code={p.code} status={p.status} version={p.version} canResume />}
                {p.type !== 'INTEREST_UPI_POSTING' && (
                  <details className="rounded-lg border border-line p-3">
                    <summary className="flex min-h-11 cursor-pointer items-center font-medium">{t('pause.edit')}</summary>
                    <div className="mt-3">
                      <PolicyEditor
                        idPrefix={`edit-${p.id}`}
                        policy={{ id: p.id, code: p.code, type: p.type as EditablePolicyType, version: p.version, fields: fieldsFromConditions(p.conditions) }}
                      />
                    </div>
                  </details>
                )}
                <details className="rounded-lg border border-line p-3">
                  <summary className="flex min-h-11 cursor-pointer items-center font-medium">{t('pause.history')}</summary>
                  <ol className="mt-3 space-y-2" aria-label={t('versions.title', { code: p.code })}>
                    {(versions.get(p.id) ?? []).map((v) => (
                      <li key={v.version} className="text-sm">
                        <p className="font-medium">{t('versions.row', { version: v.version, status: t(`status.${v.status}`), name: v.changedByName ?? '—', date: when(v.changedAt) })}</p>
                        <p className="text-muted">{describe(v.conditions)}</p>
                        <p className="text-xs text-muted">{t('versions.reason', { reason: v.reason })}</p>
                      </li>
                    ))}
                  </ol>
                </details>
              </CardBody>
            </Card>
          ))}
        </section>
      )}
      <Card>
        <CardHeader title={t('editor.newTitle')} />
        <CardBody>
          <PolicyEditor idPrefix="new-policy" />
        </CardBody>
      </Card>
    </div>
  );
}
