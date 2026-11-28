// Owner: T4. Complaints register (spec §2.5): server-paged, branch-scoped, side panel for details.
import { Suspense } from 'react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import {
  COMPLAINT_TRANSITIONS, getComplaint, listComplaintOwners, listComplaints, listStaffForCustomer, type ComplaintListQuery, type ComplaintRow,
} from '@mmgc/customers';
import { COMPLAINT_STATUSES, addDays, todayIST, type ComplaintStatus } from '@mmgc/domain';
import { NotFoundError } from '@mmgc/platform';
import { Alert, PageHeader, Select, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { ComplaintList } from './complaint-list';
import { ComplaintDetailForm, OpenComplaintForm } from './complaint-forms';

type SP = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const PAGE_SIZE = 50;
type SortId = 'dueDate' | 'createdAt' | 'status';

export default async function ComplaintsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'complaints.manage' });
  const raw = await searchParams;
  const sp = {
    open: first(raw.open), status: first(raw.status), overdue: first(raw.overdue) === '1', mine: first(raw.mine) === '1',
    sort: first(raw.sort), page: Number.parseInt(first(raw.page), 10),
  };
  const t = await getTranslations('relationships');
  const format = await getFormatter();
  const db = getDb();

  const sortMatch = /^(dueDate|createdAt|status)\.(asc|desc)$/.exec(sp.sort);
  const statusFilter: ComplaintStatus[] | undefined = sp.status === 'all'
    ? undefined
    : (COMPLAINT_STATUSES as readonly string[]).includes(sp.status) ? [sp.status as ComplaintStatus] : ['OPEN', 'IN_PROGRESS'];
  const query: ComplaintListQuery = {
    page: Number.isFinite(sp.page) && sp.page > 0 ? sp.page : 1,
    pageSize: PAGE_SIZE,
    sort: sortMatch ? { id: sortMatch[1] as SortId, desc: sortMatch[2] === 'desc' } : undefined,
    status: statusFilter,
    overdueOnly: sp.overdue,
    ownerStaffId: sp.mine ? user.staff.id : undefined,
  };
  const result = await listComplaints(db, user.actor, query);
  const pages = Math.max(Math.ceil(result.total / PAGE_SIZE), 1);

  let selected: ComplaintRow | null = null;
  let missing = false;
  if (sp.open && sp.open !== 'new') {
    try {
      selected = await getComplaint(db, user.actor, sp.open);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
      missing = true;
    }
  }
  const owners = sp.open === 'new'
    ? await listComplaintOwners(db, user.actor)
    : selected ? await listStaffForCustomer(db, user.actor, selected.customerId, 'complaints.manage') : [];
  // Keep the current owner selectable even if they are no longer active, so saving another field does not drop them.
  if (selected?.ownerStaffId && selected.ownerName && !owners.some((o) => o.id === selected!.ownerStaffId)) {
    owners.push({ id: selected.ownerStaffId, name: selected.ownerName });
  }
  const fmtDate = (d: string) => format.dateTime(new Date(`${d}T00:00:00+05:30`), { dateStyle: 'medium' });

  const hrefWith = (updates: Record<string, string | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(raw)) { const f = first(v); if (f) p.set(k, f); }
    for (const [k, v] of Object.entries(updates)) { if (v === null) p.delete(k); else p.set(k, v); }
    const qs = p.toString();
    return qs ? `/complaints?${qs}` : '/complaints';
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('complaintsTitle')}
        subtitle={t('complaints.count', { count: result.total })}
        actions={<Link href={hrefWith({ open: 'new' })} scroll={false} className={buttonClass()}>{t('complaints.add')}</Link>}
      />
      <form className="flex flex-wrap items-end gap-3" aria-label={t('complaints.filters')}>
        <label className="text-sm" htmlFor="complaint-filter-status">
          {t('complaints.filterStatus')}
          <Select id="complaint-filter-status" name="status" defaultValue={sp.status || 'open'} className="mt-1 w-52">
            <option value="open">{t('complaints.filterAllOpen')}</option>
            <option value="all">{t('complaints.filterAll')}</option>
            {COMPLAINT_STATUSES.map((s) => <option key={s} value={s}>{t(`complaints.statuses.${s}`)}</option>)}
          </Select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="overdue" value="1" defaultChecked={sp.overdue} className="size-4" />
          {t('complaints.filterOverdue')}
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="mine" value="1" defaultChecked={sp.mine} className="size-4" />
          {t('complaints.filterMine')}
        </label>
        {sp.sort && <input type="hidden" name="sort" value={sp.sort} />}
        <button type="submit" className={buttonClass('secondary', 'sm')}>{t('complaints.filter')}</button>
      </form>
      <Suspense>
        <ComplaintList
          rowNumberOffset={(query.page! - 1) * PAGE_SIZE}
          rows={result.rows.map((r) => ({
            id: r.id, cid: r.cid, customerName: r.customerName, category: r.category, ownerName: r.ownerName, dueDate: r.dueDate,
            dueLabel: fmtDate(r.dueDate), status: r.status, overdue: r.overdue,
          }))}
          panelTitle={sp.open === 'new' ? t('complaints.add') : selected ? `${selected.customerName} · ${selected.cid}` : missing ? t('complaints.notFoundTitle') : ''}
        >
          {sp.open === 'new' ? (
            <OpenComplaintForm owners={owners} defaultDue={addDays(todayIST(), 7)} />
          ) : selected ? (
            <ComplaintDetailForm
              key={selected.id}
              complaint={{
                id: selected.id, cid: selected.cid, customerName: selected.customerName, category: selected.category, description: selected.description,
                ownerStaffId: selected.ownerStaffId, dueDate: selected.dueDate, status: selected.status, resolution: selected.resolution,
                overdue: selected.overdue, version: selected.version,
              }}
              owners={owners}
              nextStatuses={COMPLAINT_TRANSITIONS[selected.status]}
            />
          ) : missing ? (
            <Alert tone="danger">{t('complaints.notFound')}</Alert>
          ) : null}
        </ComplaintList>
      </Suspense>
      {pages > 1 && (
        <nav className="flex flex-wrap items-center justify-between gap-3 text-sm" aria-label={t('complaints.pageOf', { page: query.page!, pages })}>
          {query.page! > 1 ? <Link className={buttonClass('secondary', 'sm')} href={hrefWith({ page: String(query.page! - 1), open: null })}>{t('complaints.prevPage')}</Link> : <span />}
          <span className="tabular-nums text-muted">{t('complaints.pageOf', { page: query.page!, pages })}</span>
          {query.page! < pages ? <Link className={buttonClass('secondary', 'sm')} href={hrefWith({ page: String(query.page! + 1), open: null })}>{t('complaints.nextPage')}</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
