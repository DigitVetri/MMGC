// Owner: 3a track C. Approval chains (MD edits → new version; preview of who approves what; versions; audit) and the
// overdue-step escalation settings (org.roleDepartments, workflow.escalation — linked from /admin/settings#escalation).
import { getFormatter, getTranslations } from 'next-intl/server';
import { REQUEST_TYPES, formatINR, type ChainDefinition, type Department, type Role } from '@mmgc/domain';
import { SettingUnreadableError, getSetting, getSettingStrict, listAudit, listSettings, type SettingKey } from '@mmgc/platform';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader } from '@mmgc/ui';
import { getChain, listChainVersions } from '@mmgc/workflow';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ChainEditor } from './chain-editor';
import { chainPaths, humanStep, permissionKey } from './chain-preview';
import { EscalationThresholdsForm, RoleDepartmentsForm } from './escalation-forms';

export default async function WorkflowAdminPage() {
  const user = await requireUser({ permission: 'workflow.manage' });
  const t = await getTranslations('workflow');
  const ta = await getTranslations('workflow.admin');
  const te = await getTranslations('workflow.escalationSettings');
  const tAll = await getTranslations();
  const format = await getFormatter();
  const db = getDb();
  // The preview shows the limit the engine will use: read strictly (an unreadable stored limit puts approvals on hold).
  // approval.limits is required with no default: null (not set yet) is told apart from an unreadable stored value.
  let limitsUnreadable = false;
  const limits = await getSettingStrict(db, 'approval.limits').catch((e: unknown) => {
    if (e instanceof SettingUnreadableError) { limitsUnreadable = true; return null; }
    throw e;
  });
  const [sla, settingRows] = await Promise.all([getSetting(db, 'sla.hours'), listSettings(db)]);
  const chains = await Promise.all(REQUEST_TYPES.map(async (type) => ({
    type,
    current: await getChain(db, type),
    versions: await listChainVersions(db, user.actor, type),
    audit: await listAudit(db, { entityType: 'approval_chain', entityId: type, limit: 10 }),
  })));
  const meta = (key: SettingKey) => {
    const r = settingRows.find((x) => x.key === key)!;
    return { value: r.value, meta: { version: r.version, updatedBy: r.updatedBy, updatedAt: r.updatedAt?.toISOString() ?? null } };
  };
  const roleDepts = meta('org.roleDepartments');
  const escalation = meta('workflow.escalation');
  const when = (d: Date) => format.dateTime(d, { dateStyle: 'medium', timeStyle: 'short' });
  const limit = limits ? formatINR(BigInt(limits.ohMaxPaise)) : '—';
  const stepName = (code: string) => (t.has(`steps.${code}`) ? t(`steps.${code}`) : humanStep(code));
  const refName = (ref: string) => (ref === 'RAISER' || ref === 'APPRAISER_OF_RECORD' ? ta(`differentFrom.${ref}`) : stepName(ref));

  const preview = (def: ChainDefinition) => {
    const p = limits ? chainPaths(def, limits) : null;
    return (
      <div className="space-y-3">
        {p ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {([['previewUpTo', p.atOrBelow], ['previewAbove', p.above]] as const).map(([k, steps]) => (
              <div key={k} className="rounded-lg border border-line bg-sunken p-3">
                <p className="text-sm font-semibold">{ta(k, { limit })}</p>
                <p className="text-sm">{steps.map(stepName).join(' → ')}</p>
              </div>
            ))}
          </div>
        ) : limitsUnreadable ? (
          <Alert tone="danger">{ta('limitsUnreadable')}</Alert>
        ) : (
          <Alert tone="warn">{ta('limitsNotSet')}</Alert>
        )}
        <p className="text-xs text-muted">{ta('previewHint')} {ta('slaPlaceholder')}</p>
        <div className="overflow-x-auto rounded-xl border border-line focus-visible:outline-2 focus-visible:outline-accent" tabIndex={0} role="region" aria-label={ta('previewTitle')}>
          <table data-cards className="w-full text-sm">
            <caption className="sr-only">{ta('previewTitle')}</caption>
            <thead className="bg-sunken text-left text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 text-right">{tAll('common.number')}</th>
                {(['step', 'doneBy', 'permission', 'when', 'deadline', 'differentFrom'] as const).map((c) => (
                  <th key={c} scope="col" className="px-3 py-2">{ta(`col.${c}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {def.steps.map((s, i) => (
                <tr key={s.code} className="border-t border-line align-top">
                  <td data-label={tAll('common.number')} className="px-3 py-2 text-right tabular-nums text-muted">{i + 1}</td>
                  <td data-label={ta('col.step')} className="px-3 py-2 font-medium">{stepName(s.code)}<span className="block text-xs text-muted">{t(`kinds.${s.kind}`)}</span></td>
                  <td data-label={ta('col.doneBy')} className="px-3 py-2">{tAll(`roles.${s.assigneeRole}`)}</td>
                  <td data-label={ta('col.permission')} className="px-3 py-2">{t(`permissions.${permissionKey(s.permission)}`)}</td>
                  <td data-label={ta('col.when')} className="px-3 py-2">{s.when ? ta(`when.${s.when.op}`, { limit }) : ta('when.always')}</td>
                  <td data-label={ta('col.deadline')} className="px-3 py-2 tabular-nums">{ta('hours', { hours: sla[s.slaKey] })}</td>
                  <td data-label={ta('col.differentFrom')} className="px-3 py-2">{s.differentFrom.map(refName).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t('chainsTitle')} subtitle={t('chainsSubtitle')} />
      <Alert tone="info">{ta('placeholderNotice')}</Alert>
      {chains.map(({ type, current, versions, audit }) => (
        <div key={type} className="space-y-6">
          <Card>
            <CardHeader title={`${t(`requestTypes.${type}`)} · ${ta('currentVersion', { version: current.version })}`} />
            <CardBody className="space-y-4">
              {!current.createdByName && <p><Badge tone="warn">{ta('seeded')}</Badge></p>}
              <h2 className="text-base font-semibold">{ta('previewTitle')}</h2>
              {preview(current.definition)}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={ta('editTitle')} />
            <CardBody>
              <ChainEditor key={current.version} requestType={type} version={current.version} definition={current.definition} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={ta('versionsTitle')} />
            <CardBody>
              <ul className="space-y-3">
                {versions.map((v) => (
                  <li key={v.version}>
                    <details className="rounded-lg border border-line p-3">
                      <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-2">
                        <span className="font-medium">{ta('versionBy', { version: v.version, name: v.createdByName ?? tAll('common.system'), date: when(v.createdAt) })}</span>
                        {v.version === current.version && <Badge tone="ok">{ta('currentVersion', { version: v.version })}</Badge>}
                        {!v.createdByName && <Badge tone="warn">{ta('seeded')}</Badge>}
                      </summary>
                      <p className="mt-2 text-sm text-muted">{v.note ?? ta('noNote')}</p>
                      <p className="mt-1 text-sm">{v.definition.steps.map((s) => stepName(s.code)).join(' → ')}</p>
                    </details>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={ta('auditTitle')} />
            <CardBody>
              {audit.length === 0 ? <p className="text-sm text-muted">{ta('noAudit')}</p> : (
                <ul className="space-y-2">
                  {audit.map((a) => (
                    <li key={a.seq.toString()} className="text-sm">
                      <p className="font-medium">{ta('auditRow', { name: a.actorName ?? tAll('common.system'), to: (a.after as { version?: number } | null)?.version ?? '—' })}</p>
                      <p className="text-xs text-muted">{when(a.at)}{a.reason ? ` · ${a.reason}` : ''}</p>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        </div>
      ))}
      <section id="escalation" aria-labelledby="escalation-title" className="scroll-mt-20 space-y-6">
        <div>
          <h2 id="escalation-title" className="text-lg font-semibold">{te('title')}</h2>
          <p className="text-sm text-muted">{te('desc')}</p>
        </div>
        <Card>
          <CardHeader title={te('roleDeptTitle')} />
          <CardBody className="space-y-4">
            <p className="text-sm text-muted">{te('roleDeptDesc')}</p>
            <RoleDepartmentsForm value={roleDepts.value as Partial<Record<Role, Department>> | null} meta={roleDepts.meta} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={te('thresholdsTitle')} />
          <CardBody className="space-y-4">
            <p className="text-sm text-muted">{te('thresholdsDesc')}</p>
            <EscalationThresholdsForm
              value={escalation.value as { personAfterHours: number; departmentHeadAfterHours: number; ohAfterHours: number }}
              meta={escalation.meta}
            />
          </CardBody>
        </Card>
      </section>
    </div>
  );
}
