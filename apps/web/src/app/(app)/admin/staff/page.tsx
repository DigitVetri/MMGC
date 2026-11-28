import { Suspense } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { isUuid } from '@mmgc/domain';
import { NotFoundError, PRIVILEGED_ROLES, getStaff, listBranches, listStaff, type StaffRow } from '@mmgc/platform';
import { Alert, Input, PageHeader, buttonClass } from '@mmgc/ui';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import { CreateStaffForm, StaffDetail } from './staff-forms';
import { StaffList } from './staff-list';

type SP = Promise<{ q?: string; inactive?: string; open?: string; sort?: string }>;

export default async function StaffPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser({ permission: 'admin.staff.manage' });
  const sp = await searchParams;
  const t = await getTranslations('staff');
  const db = getDb();
  const [rows, branches] = await Promise.all([
    listStaff(db, { q: sp.q, includeInactive: sp.inactive === '1' }),
    listBranches(db, { activeOnly: true }),
  ]);
  let selected: StaffRow | null = null;
  let missing = false;
  if (sp.open && sp.open !== 'new') {
    if (!isUuid(sp.open)) missing = true;
    else try {
      selected = await getStaff(db, sp.open);
    } catch (e) {
      if (!(e instanceof NotFoundError)) throw e;
      missing = true;
    }
  }
  const isMd = user.roles.includes('MD');
  const privilegedRoles = [...PRIVILEGED_ROLES];
  const branchOptions = branches.map((b) => ({ id: b.id, name: b.name }));

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', { count: rows.length })}
        actions={<Link href="/admin/staff?open=new" scroll={false} className={buttonClass()}>{t('add')}</Link>}
      />
      <form className="flex flex-wrap items-center gap-3" role="search">
        <label className="sr-only" htmlFor="staff-q">{t('searchStaff')}</label>
        <Input id="staff-q" name="q" defaultValue={sp.q} placeholder={t('searchStaff')} className="max-w-xs" />
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="inactive" value="1" defaultChecked={sp.inactive === '1'} className="size-4" />
          {t('showInactive')}
        </label>
        <button type="submit" className={buttonClass('secondary', 'sm')}>{t('filter')}</button>
      </form>
      <Suspense>
        <StaffList
          rows={rows.map((r) => ({
            id: r.id, name: r.name, mobile: r.mobile, branchName: r.branchName, department: r.department, roles: r.roles,
            active: r.active, locked: r.locked, pinIsStarter: r.pinIsStarter, totpEnabled: r.totpEnabled,
          }))}
          panelTitle={sp.open === 'new' ? t('add') : selected?.name ?? (missing ? t('notFoundTitle') : '')}
        >
          {sp.open === 'new' ? (
            <CreateStaffForm branches={branchOptions} canGrantPrivileged={isMd} privilegedRoles={privilegedRoles} />
          ) : selected ? (
            <StaffDetail
              key={selected.id}
              staff={{
                id: selected.id, name: selected.name, mobile: selected.mobile, branchId: selected.branchId,
                department: selected.department, isDepartmentHead: selected.isDepartmentHead, active: selected.active, roles: selected.roles, passkeyCount: selected.passkeyCount,
              }}
              branches={branchOptions}
              canGrantPrivileged={isMd}
              privilegedRoles={privilegedRoles}
              isSelf={selected.id === user.staff.id}
            />
          ) : missing ? (
            <Alert tone="danger">{t('notFound')}</Alert>
          ) : null}
        </StaffList>
      </Suspense>
    </div>
  );
}
