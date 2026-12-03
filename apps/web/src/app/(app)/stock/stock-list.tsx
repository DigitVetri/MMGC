'use client';
// Owner: 3b track D. The stock list: table (cards below 640 px) and totals.
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { formatGrams, formatINR } from '@mmgc/domain';
import { DataTable, Money } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface StockRowView {
  lotId: string;
  lotNo: string;
  branchId: string;
  branchName: string;
  netMg: number;
  /** paise as a string. */
  costPaise: string;
  purchaseRef: string;
  /** "1 Dec 2026". */
  boughtOn: string;
}

export function StockList({ rows }: { rows: StockRowView[] }) {
  const t = useTranslations('purchase.stock');
  const columns = useMemo<ColumnDef<StockRowView, unknown>[]>(() => [
    { id: 'lot', accessorKey: 'lotNo', header: t('lot'), meta: { label: t('lot') }, cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.lotNo}</span> },
    { id: 'branch', accessorKey: 'branchName', header: t('branch'), meta: { label: t('branch') }, cell: ({ row }) => <span>{row.original.branchName}</span> },
    { id: 'purchase', accessorKey: 'purchaseRef', header: t('purchase'), meta: { label: t('purchase') }, cell: ({ row }) => <span className="tabular-nums">{row.original.purchaseRef}</span> },
    { id: 'bought', accessorKey: 'boughtOn', header: t('bought'), meta: { label: t('bought') }, cell: ({ row }) => <span className="tabular-nums">{row.original.boughtOn}</span> },
    { id: 'weight', accessorKey: 'netMg', header: t('weight'), meta: { label: t('weight'), align: 'right' }, cell: ({ row }) => <span className="tabular-nums">{formatGrams(row.original.netMg)}</span> },
    { id: 'cost', accessorKey: 'costPaise', header: t('cost'), meta: { label: t('cost'), align: 'right' },
      sortingFn: (a, b) => { const x = BigInt(a.original.costPaise); const y = BigInt(b.original.costPaise); return x < y ? -1 : x > y ? 1 : 0; },
      cell: ({ row }) => <Money paise={row.original.costPaise} display="always" /> },
  ], [t]);
  const { sorting, setSorting } = useListPanel();
  const weight = rows.reduce((s, r) => s + r.netMg, 0);
  const cost = rows.reduce((s, r) => s + BigInt(r.costPaise), 0n);
  return (
    <div className="space-y-3">
      {rows.length > 0 && <p className="text-sm tabular-nums text-ink">{t('totals', { count: rows.length, weight: formatGrams(weight), cost: formatINR(cost, { paise: 'always' }) })}</p>}
      {/* Final review P-M11: the sort headers work (the sort lives in the URL, ?sort=). */}
      <DataTable
        columns={columns} data={rows} getRowId={(r) => r.lotId} caption={t('caption')} emptyText={t('empty')} sorting={sorting} onSortingChange={setSorting}
      />
    </div>
  );
}
