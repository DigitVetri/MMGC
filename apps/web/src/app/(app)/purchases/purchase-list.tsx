'use client';
// Owner: 3b track D. Gold purchases (newest first): table + side panel (?open=<id>), F1/F2; cards below 640 px (DataTable).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { formatGrams } from '@mmgc/domain';
import { Badge, DataTable, Money, SidePanel, buttonClass, type BadgeTone } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface PurchaseRowView {
  id: string;
  ref: string;
  status: 'DRAFT' | 'CONSENT_UPLOADED' | 'CONSENT_CONFIRMED' | 'SUBMITTED' | 'COMPLETED' | 'CANCELLED';
  source: 'FRESH_APPRAISAL' | 'LOAN_LOT' | 'TAKEOVER_LOT';
  customerName: string;
  customerCid: string;
  /** paise as a string (server → client). */
  netPaise: string;
  netMg: number;
  /** Already shown as "1 Dec 2026". */
  rateDate: string;
}

export const STATUS_TONE: Record<PurchaseRowView['status'], BadgeTone> = {
  DRAFT: 'warn', CONSENT_UPLOADED: 'warn', CONSENT_CONFIRMED: 'navy', SUBMITTED: 'navy', COMPLETED: 'ok', CANCELLED: 'neutral',
};

export function PurchaseList({ rows }: { rows: PurchaseRowView[] }) {
  const t = useTranslations('purchase');
  const tc = useTranslations('common');
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);
  const columns = useMemo<ColumnDef<PurchaseRowView, unknown>[]>(() => [
    {
      id: 'ref', accessorKey: 'ref', header: t('list.ref'), meta: { label: t('list.ref') },
      cell: ({ row }) => <span className="font-medium tabular-nums text-ink">{row.original.ref}</span>,
    },
    {
      id: 'customer', accessorKey: 'customerName', header: t('list.customer'), meta: { label: t('list.customer') },
      cell: ({ row }) => (
        <div>
          <p className="text-ink">{row.original.customerName}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.customerCid}</p>
        </div>
      ),
    },
    {
      id: 'status', accessorKey: 'status', header: t('list.status'), meta: { label: t('list.status') },
      cell: ({ row }) => <Badge tone={STATUS_TONE[row.original.status]}>{t(`status.${row.original.status}`)}</Badge>,
    },
    {
      id: 'source', accessorKey: 'source', header: t('list.source'), meta: { label: t('list.source') },
      cell: ({ row }) => <span className="text-sm">{t(`source.${row.original.source}`)}</span>,
    },
    {
      id: 'weight', accessorKey: 'netMg', header: t('list.weight'), meta: { label: t('list.weight'), align: 'right' },
      cell: ({ row }) => <span className="tabular-nums">{formatGrams(row.original.netMg)}</span>,
    },
    {
      id: 'net', accessorFn: (r) => Number(r.netPaise), header: t('list.net'), meta: { label: t('list.net'), align: 'right' },
      cell: ({ row }) => <Money paise={row.original.netPaise} display="always" />,
    },
  ], [t]);
  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const sel = rows.find((r) => r.id === panel.openId) ?? null;
  return (
    <>
      <DataTable
        columns={columns} data={rows} getRowId={(r) => r.id} caption={t('list.caption')} emptyText={t('list.empty')}
        activeRowId={panel.openId} sorting={panel.sorting} onSortingChange={panel.setSorting} onRowOpen={onRowOpen} onOrderChange={onOrderChange}
      />
      <SidePanel
        open={!!sel} title={sel?.ref ?? ''} subtitle={sel ? `${sel.customerName} · ${sel.customerCid}` : undefined}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close} onPrev={prevId ? () => panel.replaceOpen(prevId) : undefined} onNext={nextId ? () => panel.replaceOpen(nextId) : undefined}
        position={index >= 0 ? { index, total: order.length } : undefined} expandHref={sel ? `/purchases/${sel.id}` : undefined}
        labels={{
          close: tc('close'), prev: tc('panelPrev'), next: tc('panelNext'), expand: tc('panelExpand'),
          position: (i, total) => tc('panelPosition', { index: i, total }),
        }}
      >
        {sel && (
          <div className="space-y-3 text-sm">
            <Badge tone={STATUS_TONE[sel.status]}>{t(`status.${sel.status}`)}</Badge>
            <p>{t(`source.${sel.source}`)} · <span className="tabular-nums">{formatGrams(sel.netMg)}</span> · {t('quote.rateOf', { date: sel.rateDate })}</p>
            <p className="text-lg font-semibold"><Money paise={sel.netPaise} display="always" /></p>
            <Link href={`/purchases/${sel.id}`} className={buttonClass()}>{t('detail.open')}</Link>
          </div>
        )}
      </SidePanel>
    </>
  );
}
