'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import type { RequestStatus, Role } from '@mmgc/domain';
import { Badge, DataTable, Money, SidePanel } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';
import { humanStep } from '../admin/workflow/chain-preview';

/** One row of the Approvals list (serialisable: paise as text, times as ISO). */
export interface ApprovalRow {
  id: string;
  ref: string;
  type: string;
  status: RequestStatus;
  currentStep: string | null;
  assigneeRole: Role | null;
  assigneeName: string | null;
  /** null for a request about an IPM member (Stage 7); the name is then the member's. */
  customerCid: string | null;
  customerName: string;
  amountPaise: string | null;
  /** Minutes the current step has been waiting (server clock), null when not waiting. */
  ageMinutes: number | null;
  slaDueAt: string | null;
  overdue: boolean;
  escalationLevel: number;
  raisedAt: string;
}

export function ApprovalsList({ rows, emptyText, panelTitle, children }: { rows: ApprovalRow[]; emptyText: string; panelTitle: string; children: ReactNode }) {
  const t = useTranslations();
  const tw = useTranslations('workflow');
  const format = useFormatter();
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);

  const columns = useMemo<ColumnDef<ApprovalRow, unknown>[]>(() => {
    const step = (code: string | null) => (code ? (tw.has(`steps.${code}`) ? tw(`steps.${code}`) : humanStep(code)) : '—');
    const age = (m: number) => {
      if (m < 60) return tw('age.minutes', { m });
      const h = Math.floor(m / 60);
      if (h < 24) return tw('age.hours', { h, m: m % 60 });
      return tw('age.days', { d: Math.floor(h / 24), h: h % 24 });
    };
    return [
      {
        id: 'ref', accessorKey: 'ref', header: tw('col.request'), meta: { label: tw('col.request') },
        cell: ({ row: { original: r } }) => (
          <div>
            <p className="font-medium tabular-nums text-ink">{r.ref}</p>
            <p className="text-xs text-muted">{tw.has(`requestTypes.${r.type}`) ? tw(`requestTypes.${r.type}`) : r.type}</p>
          </div>
        ),
      },
      {
        id: 'customer', accessorKey: 'customerName', header: tw('col.customer'), meta: { label: tw('col.customer') },
        cell: ({ row: { original: r } }) => (
          <div>
            <p className="font-medium text-ink">{r.customerName}</p>
            <p className="text-xs tabular-nums text-muted">{r.customerCid}</p>
          </div>
        ),
      },
      {
        id: 'step', accessorFn: (r) => r.currentStep ?? '', header: tw('col.step'), meta: { label: tw('col.step') },
        cell: ({ row: { original: r } }) => (
          <div>
            <p>{step(r.currentStep)}</p>
            {r.currentStep && <p className="text-xs text-muted">{r.assigneeName ?? (r.assigneeRole ? t(`roles.${r.assigneeRole}`) : '')}</p>}
          </div>
        ),
      },
      {
        id: 'amount', accessorFn: (r) => (r.amountPaise === null ? -1 : Number(r.amountPaise)), header: tw('col.amount'), meta: { label: tw('col.amount'), align: 'right' },
        cell: ({ row: { original: r } }) => (r.amountPaise === null ? '—' : <Money paise={r.amountPaise} />),
      },
      {
        id: 'age', accessorFn: (r) => r.ageMinutes ?? -1, header: tw('col.age'), meta: { label: tw('col.age'), align: 'right' },
        cell: ({ row: { original: r } }) => (r.ageMinutes === null ? '—' : age(r.ageMinutes)),
      },
      {
        id: 'deadline', accessorFn: (r) => r.slaDueAt ?? '', header: tw('col.deadline'), meta: { label: tw('col.deadline') },
        cell: ({ row: { original: r } }) => (
          <div className="flex flex-wrap items-center justify-end gap-1 sm:justify-start">
            <span className="tabular-nums">{r.slaDueAt ? format.dateTime(new Date(r.slaDueAt), { dateStyle: 'medium', timeStyle: 'short' }) : '—'}</span>
            {r.overdue && <Badge tone="danger">{tw('overdue')}</Badge>}
            {r.escalationLevel > 0 && <Badge tone="warn">{tw(`escalation.${r.escalationLevel as 1 | 2 | 3}`)}</Badge>}
          </div>
        ),
      },
      {
        id: 'status', accessorKey: 'status', header: tw('col.status'), meta: { label: tw('col.status') },
        cell: ({ row: { original: r } }) => (
          <Badge tone={r.status === 'PENDING' ? 'gold' : r.status === 'COMPLETED' ? 'ok' : r.status === 'RETURNED' ? 'warn' : 'neutral'}>{tw(`status.${r.status}`)}</Badge>
        ),
      },
    ];
  }, [t, tw, format]);

  const index = panel.openId ? order.indexOf(panel.openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption={tw('listCaption')}
        emptyText={emptyText}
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
