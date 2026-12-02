'use client';
// Owner: Stage 4 track C. The board of gold on the road (a table; cards on a phone): lot, runner, since when, the last
// checkpoint of this trip, net weight, value (track D's valuation) and whether it is past the MD's transit limits.
import { useMemo } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge, DataTable } from '@mmgc/ui';

export interface TransitRowView {
  lotId: string;
  lotNo: string;
  runnerName: string;
  since: string;
  age: string;
  lastPing: string | null;
  net: string;
  value: string | null;
  frozen: boolean;
  overdue: 'OH' | 'MD' | null;
}

export function TransitBoard({ rows }: { rows: TransitRowView[] }) {
  const t = useTranslations('transit.board');
  const columns = useMemo<ColumnDef<TransitRowView, unknown>[]>(() => [
    {
      id: 'lot', accessorKey: 'lotNo', header: t('lot'), enableSorting: false, meta: { label: t('lot') },
      cell: ({ row }) => (
        <Link href={`/custody/lots/${row.original.lotId}`} className="font-medium text-navy underline-offset-2 hover:underline" aria-label={t('openLot', { lotNo: row.original.lotNo })}>
          {row.original.lotNo}
        </Link>
      ),
    },
    { id: 'runner', accessorKey: 'runnerName', header: t('runner'), enableSorting: false, meta: { label: t('runner') } },
    {
      id: 'since', accessorKey: 'since', header: t('since'), enableSorting: false, meta: { label: t('since') },
      cell: ({ row }) => <span className="tabular-nums">{row.original.since}<span className="block text-xs text-muted">{row.original.age}</span></span>,
    },
    {
      id: 'ping', accessorKey: 'lastPing', header: t('lastCheckpoint'), enableSorting: false, meta: { label: t('lastCheckpoint') },
      cell: ({ row }) => row.original.lastPing ?? <span className="text-muted">{t('noCheckpoint')}</span>,
    },
    { id: 'net', accessorKey: 'net', header: t('net'), enableSorting: false, meta: { label: t('net'), align: 'right' } },
    {
      id: 'value', accessorKey: 'value', header: t('value'), enableSorting: false, meta: { label: t('value'), align: 'right' },
      cell: ({ row }) => row.original.value ?? <span className="text-muted">{t('notValued')}</span>,
    },
    {
      id: 'state', header: t('state'), enableSorting: false, meta: { label: t('state') },
      cell: ({ row }) => (
        <span className="flex flex-wrap gap-1">
          {row.original.frozen && <Badge tone="danger">{t('frozen')}</Badge>}
          {row.original.overdue === 'MD' && <Badge tone="danger">{t('overdueMd')}</Badge>}
          {row.original.overdue === 'OH' && <Badge tone="warn">{t('overdueOh')}</Badge>}
          {!row.original.frozen && !row.original.overdue && <Badge tone="ok">{t('onTime')}</Badge>}
        </span>
      ),
    },
  ], [t]);
  return <DataTable columns={columns} data={rows} getRowId={(r) => r.lotId} caption={t('caption')} emptyText={t('empty')} />;
}
