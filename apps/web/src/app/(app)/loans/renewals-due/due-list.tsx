'use client';
// Owner: 3b track B. Loans at or near maturity (earliest first): table + side panel (?open=<loanId>), F1/F2.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { formatINR } from '@mmgc/domain';
import { DataTable, Money, SidePanel, buttonClass } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface DueRowView {
  loanId: string;
  subHead: string;
  customerCid: string;
  customerName: string;
  maturityDate: string;
  maturityText: string;
  /** paise as a string (server → client). */
  outstandingPaise: string;
}

export function DueList({ rows }: { rows: DueRowView[] }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.loanId));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);
  const columns = useMemo<ColumnDef<DueRowView, unknown>[]>(() => [
    {
      id: 'subHead', accessorKey: 'subHead', header: t('renewal.list.loan'), meta: { label: t('renewal.list.loan') },
      cell: ({ row }) => <span className="font-medium tabular-nums text-ink">{row.original.subHead}</span>,
    },
    {
      id: 'customer', accessorKey: 'customerName', header: t('renewal.list.customer'), meta: { label: t('renewal.list.customer') },
      cell: ({ row }) => (
        <div>
          <p className="text-ink">{row.original.customerName}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.customerCid}</p>
        </div>
      ),
    },
    {
      id: 'maturity', accessorKey: 'maturityDate', header: t('renewal.list.maturity'), meta: { label: t('renewal.list.maturity') },
      cell: ({ row }) => <span className="tabular-nums">{row.original.maturityText}</span>,
    },
    {
      id: 'outstanding', accessorFn: (r) => Number(r.outstandingPaise), header: t('renewal.list.outstanding'), meta: { label: t('renewal.list.outstanding'), align: 'right' },
      cell: ({ row }) => <Money paise={row.original.outstandingPaise} display="always" />,
    },
  ], [t]);
  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const sel = rows.find((r) => r.loanId === panel.openId) ?? null;
  return (
    <>
      <DataTable
        columns={columns} data={rows} getRowId={(r) => r.loanId} caption={t('renewal.list.caption')} emptyText={t('renewal.list.empty')}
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
            <p>{t('renewal.list.panelText', { date: sel.maturityText, amount: formatINR(BigInt(sel.outstandingPaise)) })}</p>
            <div className="flex flex-wrap gap-3">
              <Link href={`/loans/${sel.loanId}/renew`} className={buttonClass()}>{t('renewal.list.renew')}</Link>
              <Link href={`/loans/${sel.loanId}`} className={buttonClass('secondary')}>{t('renewal.list.openLoan')}</Link>
            </div>
          </div>
        )}
      </SidePanel>
    </>
  );
}
