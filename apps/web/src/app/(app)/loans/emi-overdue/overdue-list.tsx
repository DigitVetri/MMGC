'use client';
// Owner: 3b track E. EMI loans with an overdue instalment (oldest first): table + side panel (?open=<loanId>), F1/F2.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable, Money, SidePanel, buttonClass } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';
import { dayText } from '../new/emi/emi-format';

export interface OverdueRowView {
  loanId: string;
  subHead: string;
  loanType: 'UNSECURED' | 'BIKE' | 'CAR';
  customerCid: string;
  customerName: string;
  overdueInstalments: number;
  /** paise as a string (server → client). */
  overduePaise: string;
  oldestDueDate: string;
}

export function OverdueList({ rows }: { rows: OverdueRowView[] }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.loanId));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);
  const columns = useMemo<ColumnDef<OverdueRowView, unknown>[]>(() => [
    {
      id: 'subHead', accessorKey: 'subHead', header: t('emi.overdue.loan'), meta: { label: t('emi.overdue.loan') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium tabular-nums text-ink">{row.original.subHead}</p>
          <p className="text-xs text-muted">{t(`loanTypes.${row.original.loanType}`)}</p>
        </div>
      ),
    },
    {
      id: 'customer', accessorKey: 'customerName', header: t('emi.overdue.customer'), meta: { label: t('emi.overdue.customer') },
      cell: ({ row }) => (
        <div>
          <p className="text-ink">{row.original.customerName}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.customerCid}</p>
        </div>
      ),
    },
    {
      id: 'oldest', accessorKey: 'oldestDueDate', header: t('emi.overdue.oldest'), meta: { label: t('emi.overdue.oldest') },
      cell: ({ row }) => <span className="tabular-nums">{dayText(row.original.oldestDueDate)}</span>,
    },
    { id: 'count', accessorKey: 'overdueInstalments', header: t('emi.overdue.count'), meta: { label: t('emi.overdue.count'), align: 'right' } },
    {
      // M2 m-E4: money is sorted as bigint paise, never a float.
      id: 'amount', accessorFn: (r) => r.overduePaise, header: t('emi.overdue.amount'), meta: { label: t('emi.overdue.amount'), align: 'right' },
      sortingFn: (a, b) => { const x = a.original.overduePaise; const y = b.original.overduePaise; return x < y ? -1 : x > y ? 1 : 0; },
      cell: ({ row }) => <Money paise={row.original.overduePaise} display="always" />,
    },
  ], [t]);
  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const sel = rows.find((r) => r.loanId === panel.openId) ?? null;
  return (
    <>
      <DataTable
        columns={columns} data={rows} getRowId={(r) => r.loanId} caption={t('emi.overdue.caption')} emptyText={t('emi.overdue.empty')}
        activeRowId={panel.openId} sorting={panel.sorting} onSortingChange={panel.setSorting} onRowOpen={onRowOpen} onOrderChange={onOrderChange}
      />
      <SidePanel
        open={!!sel} title={sel?.subHead ?? ''} subtitle={sel ? `${sel.customerName} · ${sel.customerCid}` : undefined}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close} onPrev={prevId ? () => panel.replaceOpen(prevId) : undefined} onNext={nextId ? () => panel.replaceOpen(nextId) : undefined}
        position={index >= 0 ? { index, total: order.length } : undefined} expandHref={sel ? `/loans/${sel.loanId}` : undefined}
        labels={{
          close: t('common.close'), prev: t('common.panelPrev'), next: t('common.panelNext'), expand: t('common.panelExpand'),
          position: (i, total) => t('common.panelPosition', { index: i, total }),
        }}
      >
        {sel && (
          <div className="space-y-3 text-sm">
            <p>{t('emi.overdue.panelText', { count: sel.overdueInstalments, date: dayText(sel.oldestDueDate) })}</p>
            <p className="text-lg font-semibold"><Money paise={sel.overduePaise} display="always" /></p>
            <Link href={`/loans/${sel.loanId}`} className={buttonClass()}>{t('emi.overdue.openLoan')}</Link>
          </div>
        )}
      </SidePanel>
    </>
  );
}
