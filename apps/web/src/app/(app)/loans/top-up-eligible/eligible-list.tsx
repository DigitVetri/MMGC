'use client';
// Owner: 3b track B. Top-up eligible loans (largest top-up first): table + side panel (?open=<loanId>), F1/F2.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { formatINR } from '@mmgc/domain';
import { DataTable, Money, SidePanel, buttonClass } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface EligibleRowView {
  loanId: string;
  subHead: string;
  customerCid: string;
  customerName: string;
  /** paise as a string (server → client). */
  maxTopUpPaise: string;
  rateDate: string;
  rateDateText: string;
}

export function EligibleList({ rows }: { rows: EligibleRowView[] }) {
  const t = useTranslations();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.loanId));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);
  const columns = useMemo<ColumnDef<EligibleRowView, unknown>[]>(() => [
    {
      id: 'subHead', accessorKey: 'subHead', header: t('topUp.list.loan'), meta: { label: t('topUp.list.loan') },
      cell: ({ row }) => <span className="font-medium tabular-nums text-ink">{row.original.subHead}</span>,
    },
    {
      id: 'customer', accessorKey: 'customerName', header: t('topUp.list.customer'), meta: { label: t('topUp.list.customer') },
      cell: ({ row }) => (
        <div>
          <p className="text-ink">{row.original.customerName}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.customerCid}</p>
        </div>
      ),
    },
    {
      id: 'max', accessorFn: (r) => Number(r.maxTopUpPaise), header: t('topUp.list.max'), meta: { label: t('topUp.list.max'), align: 'right' },
      cell: ({ row }) => <Money paise={row.original.maxTopUpPaise} display="always" />,
    },
    {
      id: 'rateDate', accessorKey: 'rateDate', header: t('topUp.list.rateDate'), meta: { label: t('topUp.list.rateDate') },
      cell: ({ row }) => <span className="tabular-nums">{row.original.rateDateText}</span>,
    },
  ], [t]);
  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const sel = rows.find((r) => r.loanId === panel.openId) ?? null;
  return (
    <>
      <DataTable
        columns={columns} data={rows} getRowId={(r) => r.loanId} caption={t('topUp.list.caption')} emptyText={t('topUp.list.empty')}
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
            <p>{t('topUp.list.panelText', { date: sel.rateDateText, amount: formatINR(BigInt(sel.maxTopUpPaise)) })}</p>
            <div className="flex flex-wrap gap-3">
              <Link href={`/loans/${sel.loanId}/top-up`} className={buttonClass()}>{t('topUp.list.topUp')}</Link>
              <Link href={`/loans/${sel.loanId}`} className={buttonClass('secondary')}>{t('topUp.list.openLoan')}</Link>
            </div>
          </div>
        )}
      </SidePanel>
    </>
  );
}
