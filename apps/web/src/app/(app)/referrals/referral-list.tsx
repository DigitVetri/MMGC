'use client';
// Owner: T4. Referral partners table + side panel (?open=<id> | new).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge, DataTable, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';
import type { PartnerView } from './referral-forms';

export function ReferralList({ rows, panelTitle, children }: { rows: PartnerView[]; panelTitle: string; children: ReactNode }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);

  const columns = useMemo<ColumnDef<PartnerView, unknown>[]>(() => [
    {
      id: 'name', accessorKey: 'name', header: t('relationships.referrals.name'), meta: { label: t('relationships.referrals.name') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">{row.original.name}</p>
          {row.original.phone && <p className="text-xs tabular-nums text-muted">{row.original.phone}</p>}
        </div>
      ),
    },
    {
      id: 'type', accessorFn: (r) => t(`relationships.referrals.types.${r.type}`), header: t('relationships.referrals.type'),
      meta: { label: t('relationships.referrals.type') },
    },
    {
      id: 'customers', accessorKey: 'customerCount', header: t('relationships.referrals.customers'),
      meta: { label: t('relationships.referrals.customers'), align: 'right' },
    },
    {
      id: 'status', header: t('relationships.referrals.status'), enableSorting: false, meta: { label: t('relationships.referrals.status') },
      cell: ({ row }) => (row.original.active ? <Badge tone="ok">{t('common.active')}</Badge> : <Badge tone="neutral">{t('relationships.referrals.inactive')}</Badge>),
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
        caption={t('relationships.referrals.caption')}
        emptyText={t('relationships.referrals.empty')}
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
