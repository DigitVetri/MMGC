// Owner: 3a track C. My approvals queue (age / deadline), all open and closed requests; the request opens in a side panel.
import { Suspense } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { RequestStatus } from '@mmgc/domain';
import { NotFoundError, can, listStaff, rolesWith } from '@mmgc/platform';
import { Alert, PageHeader, cn } from '@mmgc/ui';
import { getRequest, listRequests, type RequestDetail, type RequestListQuery } from '@mmgc/workflow';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ApprovalsList, type ApprovalRow } from './approvals-list';
import { RequestPanel } from './request-panel';

type SP = Promise<{ view?: string; open?: string; sort?: string }>;
const VIEWS = ['mine', 'open', 'closed'] as const;
type View = (typeof VIEWS)[number];
const QUERIES: Record<View, RequestListQuery> = {
  mine: { waitingOnMe: true },
  open: { status: ['PENDING', 'RETURNED'] as RequestStatus[] },
  closed: { status: ['COMPLETED', 'REJECTED', 'CANCELLED'] as RequestStatus[] },
};
const PAGE_SIZE = 200;

export default async function ApprovalsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'requests.view' });
  const sp = await searchParams;
  const view: View = (VIEWS as readonly string[]).includes(sp.view ?? '') ? (sp.view as View) : 'mine';
  const t = await getTranslations('workflow');
  const tAll = await getTranslations();
  const db = getDb();
  const list = await listRequests(db, user.actor, { ...QUERIES[view], pageSize: PAGE_SIZE });

  let detail: RequestDetail | null = null;
  let missing = false;
  if (sp.open) {
    try {
      detail = await getRequest(db, user.actor, sp.open);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
      missing = true;
    }
  }

  // Reassign choices: people and roles that may do the current step (the service re-checks every rule).
  let people: { value: string; label: string }[] = [];
  let roles: { value: string; label: string }[] = [];
  const step = detail?.chain.steps.find((s) => s.code === detail?.currentStep);
  if (detail?.can.reassign && step) {
    const allowed = rolesWith(step.permission);
    const branchId = detail.branchId;
    people = (await listStaff(db))
      .filter((s) => s.id !== detail!.raisedBy && can({ staffId: s.id, roles: s.roles, branchId: s.branchId, ip: null }, step.permission, { branchId }))
      .map((s) => ({ value: s.id, label: `${s.name} · ${s.roles.filter((r) => allowed.includes(r)).map((r) => tAll(`roles.${r}`)).join(', ')}` }));
    roles = allowed.map((r) => ({ value: r, label: tAll(`roles.${r}`) }));
  }

  const now = Date.now();
  const rows: ApprovalRow[] = list.rows.map((r) => ({
    id: r.id, ref: r.ref, type: r.type, status: r.status, currentStep: r.currentStep, assigneeRole: r.assigneeRole, assigneeName: r.assigneeName,
    customerCid: r.customerCid, customerName: r.customerName, amountPaise: r.amountPaise?.toString() ?? null,
    ageMinutes: r.status === 'PENDING' && r.stepStartedAt ? Math.max(0, Math.floor((now - r.stepStartedAt.getTime()) / 60_000)) : null,
    slaDueAt: r.status === 'PENDING' ? r.slaDueAt?.toISOString() ?? null : null,
    overdue: r.status === 'PENDING' && !!r.slaDueAt && r.slaDueAt.getTime() < now,
    escalationLevel: r.status === 'PENDING' ? r.escalationLevel : 0, raisedAt: r.raisedAt.toISOString(),
  }));

  return (
    <div className="space-y-4">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <nav aria-label={t('views.label')} className="flex flex-wrap gap-2">
        {VIEWS.map((v) => (
          <Link
            key={v}
            href={`/approvals?view=${v}`}
            scroll={false}
            aria-current={v === view ? 'page' : undefined}
            className={cn(
              'inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              v === view ? 'border-navy bg-navy text-on-navy' : 'border-line bg-surface text-ink hover:bg-sunken',
            )}
          >
            {t(`views.${v}`)}
          </Link>
        ))}
      </nav>
      {list.total > list.rows.length && <Alert tone="info">{t('shownFirst', { shown: list.rows.length, total: list.total })}</Alert>}
      <Suspense>
        <ApprovalsList
          key={view}
          rows={rows}
          emptyText={t(`empty.${view}`)}
          panelTitle={detail ? `${detail.ref} · ${detail.customerName}` : missing ? t('notFoundTitle') : ''}
        >
          {detail ? (
            <RequestPanel key={`${detail.id}:${detail.version}`} r={detail} people={people} roles={roles} />
          ) : missing ? (
            <Alert tone="danger">{t('notFound')}</Alert>
          ) : null}
        </ApprovalsList>
      </Suspense>
    </div>
  );
}
