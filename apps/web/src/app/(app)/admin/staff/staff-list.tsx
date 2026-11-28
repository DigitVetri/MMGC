'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import type { Department, Role } from '@mmgc/domain';
import { Badge, DataTable, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface StaffListRow {
  id: string;
  name: string;
  mobile: string;
  branchName: string;
  department: Department;
  roles: Role[];
  active: boolean;
  locked: boolean;
  pinIsStarter: boolean;
  totpEnabled: boolean;
}

export function StaffList({ rows, panelTitle, children }: { rows: StaffListRow[]; panelTitle: string; children: ReactNode }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);

  const columns = useMemo<ColumnDef<StaffListRow, unknown>[]>(() => [
    {
      id: 'name', accessorKey: 'name', header: t('staff.name'), meta: { label: t('staff.name') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">{row.original.name}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.mobile}</p>
        </div>
      ),
    },
    {
      id: 'roles', header: t('staff.roles'), enableSorting: false, meta: { label: t('staff.roles') },
      cell: ({ row }) => (
        <div className="flex flex-wrap justify-end gap-1 sm:justify-start">
          {row.original.roles.map((r) => <Badge key={r} tone="navy">{t(`roles.${r}`)}</Badge>)}
        </div>
      ),
    },
    { id: 'department', accessorFn: (r) => t(`departments.${r.department}`), header: t('staff.department'), meta: { label: t('staff.department') } },
    { id: 'branch', accessorKey: 'branchName', header: t('staff.branch'), meta: { label: t('staff.branch') } },
    {
      id: 'status', header: t('staff.status'), enableSorting: false, meta: { label: t('staff.status') },
      cell: ({ row: { original: s } }) => (
        <div className="flex flex-wrap justify-end gap-1 sm:justify-start">
          {!s.active && <Badge tone="neutral">{t('staff.statusInactive')}</Badge>}
          {s.locked && <Badge tone="danger">{t('staff.statusLocked')}</Badge>}
          {s.pinIsStarter && <Badge tone="warn">{t('staff.statusStarterPin')}</Badge>}
          {s.totpEnabled && <Badge tone="ok">{t('staff.status2fa')}</Badge>}
        </div>
      ),
    },
  ], [t]);

  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption={t('staff.title')}
        emptyText={t('staff.empty')}
        numberLabel={t('common.number')}
        activeRowId={panel.openId}
        sorting={panel.sorting}
        onSortingChange={panel.setSorting}
        onRowOpen={onRowOpen}
        onOrderChange={onOrderChange}
      />
      <SidePanel
        open={!!panel.openId}
        title={panelTitle}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close}
        onPrev={prevId ? () => panel.replaceOpen(prevId) : undefined}
        onNext={nextId ? () => panel.replaceOpen(nextId) : undefined}
        position={index >= 0 ? { index, total: order.length } : undefined}
        labels={{
          close: t('common.close'), prev: t('common.panelPrev'), next: t('common.panelNext'), expand: t('common.panelExpand'),
          position: (i, total) => t('common.panelPosition', { index: i, total }),
        }}
      >
        {children}
      </SidePanel>
    </>
  );
}
