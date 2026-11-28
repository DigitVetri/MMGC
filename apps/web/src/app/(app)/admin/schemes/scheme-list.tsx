'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { formatBps, type InterestBasis, type LoanType } from '@mmgc/domain';
import { Badge, DataTable, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface SchemeRow {
  id: string; code: string; name: string; concernCode: string; loanType: LoanType;
  /** null when the latest version cannot be read (`unreadable`). */
  interestBasis: InterestBasis | null; rateBps: number | null; maxLtvBps: number | null; version: number; active: boolean;
  /** The latest version is an upgraded v1 with assumed rules: loans cannot be booked until an MD saves it again. */
  needsUpgrade: boolean;
  unreadable: boolean;
}

export function SchemeList({ rows, panelTitle, children }: { rows: SchemeRow[]; panelTitle: string; children: ReactNode }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);
  const columns = useMemo<ColumnDef<SchemeRow, unknown>[]>(() => [
    { id: 'code', accessorKey: 'code', header: t('schemes.code'), meta: { label: t('schemes.code') }, cell: ({ getValue }) => <span className="font-mono">{String(getValue())}</span> },
    { id: 'name', accessorKey: 'name', header: t('schemes.name'), meta: { label: t('schemes.name') } },
    { id: 'concern', accessorKey: 'concernCode', header: t('schemes.concern'), meta: { label: t('schemes.concern') } },
    { id: 'type', accessorFn: (r) => t(`loanTypes.${r.loanType}`), header: t('schemes.loanType'), meta: { label: t('schemes.loanType') } },
    {
      id: 'interest', accessorKey: 'rateBps', header: t('schemes.interest'), meta: { label: t('schemes.interest'), align: 'right' },
      cell: ({ row: { original: r } }) => (r.rateBps === null ? '—'
        : t(r.interestBasis === 'MONTHLY_RATE' ? 'schemes.perMonth' : 'schemes.perYear', { rate: formatBps(r.rateBps) })),
    },
    { id: 'ltv', accessorKey: 'maxLtvBps', header: t('schemes.maxLtv'), meta: { label: t('schemes.maxLtv'), align: 'right' }, cell: ({ row }) => (row.original.maxLtvBps ? formatBps(row.original.maxLtvBps) : '—') },
    { id: 'version', accessorKey: 'version', header: t('schemes.version'), meta: { label: t('schemes.version'), align: 'right' }, cell: ({ getValue }) => t('schemes.versionShort', { version: Number(getValue()) }) },
    {
      id: 'status', accessorKey: 'active', header: t('schemes.status'), meta: { label: t('schemes.status') },
      cell: ({ row }) => (
        <span className="inline-flex flex-wrap gap-1">
          {row.original.active ? <Badge tone="ok">{t('common.active')}</Badge> : <Badge>{t('common.inactive')}</Badge>}
          {row.original.needsUpgrade && <Badge tone="warn">{t('schemes.upgradeBadge')}</Badge>}
          {row.original.unreadable && <Badge tone="danger">{t('schemes.unreadableBadge')}</Badge>}
        </span>
      ),
    },
  ], [t]);
  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  return (
    <>
      <DataTable
        columns={columns} data={rows} getRowId={(r) => r.id} caption={t('schemes.title')} emptyText={t('schemes.empty')}
        numberLabel={t('common.number')} activeRowId={panel.openId} sorting={panel.sorting} onSortingChange={panel.setSorting}
        onRowOpen={onRowOpen} onOrderChange={onOrderChange}
      />
      <SidePanel
        open={!!panel.openId} title={panelTitle}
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
