'use client';
// Owner: T4. Complaints register table + side panel (?open=<id> | new).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { COMPLAINT_STATUSES, type ComplaintStatus } from '@mmgc/domain';
import { Badge, DataTable, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';
import { STATUS_TONE } from './status-tone';

export interface ComplaintListRow {
  id: string;
  cid: string;
  customerName: string;
  category: string;
  ownerName: string | null;
  dueDate: string;
  dueLabel: string;
  status: ComplaintStatus;
  overdue: boolean;
}

export function ComplaintList({ rows, panelTitle, rowNumberOffset, children }: { rows: ComplaintListRow[]; panelTitle: string; rowNumberOffset: number; children: ReactNode }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);

  const columns = useMemo<ColumnDef<ComplaintListRow, unknown>[]>(() => [
    {
      id: 'customer', header: t('relationships.complaints.customer'), enableSorting: false, meta: { label: t('relationships.complaints.customer') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">{row.original.customerName}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.cid}</p>
        </div>
      ),
    },
    {
      id: 'category', header: t('relationships.complaints.category'), enableSorting: false, meta: { label: t('relationships.complaints.category') },
      accessorFn: (r) => t(`relationships.complaints.categories.${r.category}`),
    },
    {
      id: 'owner', header: t('relationships.complaints.owner'), enableSorting: false, meta: { label: t('relationships.complaints.owner') },
      accessorFn: (r) => r.ownerName ?? t('relationships.complaints.noOwner'),
    },
    {
      id: 'dueDate', accessorKey: 'dueDate', header: t('relationships.complaints.dueDate'), meta: { label: t('relationships.complaints.dueDate') },
      cell: ({ row }) => (
        <span className="inline-flex flex-wrap items-center justify-end gap-2 sm:justify-start">
          <span className="tabular-nums">{row.original.dueLabel}</span>
          {row.original.overdue && <Badge tone="danger">{t('relationships.complaints.overdue')}</Badge>}
        </span>
      ),
    },
    {
      id: 'status', accessorKey: 'status', header: t('relationships.complaints.status'), meta: { label: t('relationships.complaints.status') },
      sortingFn: (a, b) => COMPLAINT_STATUSES.indexOf(a.original.status) - COMPLAINT_STATUSES.indexOf(b.original.status),
      cell: ({ row }) => <Badge tone={STATUS_TONE[row.original.status]}>{t(`relationships.complaints.statuses.${row.original.status}`)}</Badge>,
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
        caption={t('relationships.complaints.caption')}
        emptyText={t('relationships.complaints.empty')}
        numberLabel={t('common.number')}
        activeRowId={panel.openId}
        sorting={panel.sorting}
        onSortingChange={panel.setSorting}
        onRowOpen={onRowOpen}
        onOrderChange={onOrderChange}
        rowNumberOffset={rowNumberOffset}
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
