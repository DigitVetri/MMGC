'use client';
// Owner: Stage 4 track D. The insurance screen's tables (cards on a phone): the comparison now, the policies (each
// opens in the side panel: ?open=<policyId> | new) and the checks of the last 30 days. Figures arrive as text.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge, DataTable, SidePanel, type BadgeTone } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface ComparisonRowView {
  key: string;
  label: string;
  held: string;
  heldValue: string | null;
  /** Why some lots have no value, counted by reason (null when every lot was valued). */
  unvalued: string | null;
  cover: string | null;
  status: string;
  earlyWarning: boolean;
  coveredUntil: string | null;
  policies: string;
}

export interface PolicyRowView {
  id: string;
  insurer: string;
  policyNo: string;
  cover: string;
  scope: 'LOCATIONS' | 'IN_TRANSIT';
  covers: string;
  validity: string;
  status: 'ACTIVE' | 'WITHDRAWN';
  hasFile: boolean;
}

export interface CheckRowView {
  id: string;
  date: string;
  trigger: 'DAILY' | 'PICKUP';
  triggerRef: string | null;
  label: string;
  held: string;
  heldValue: string | null;
  unvalued: string | null;
  cover: string | null;
  status: string;
  earlyWarning: boolean;
}

export const STATUS_TONE: Record<string, BadgeTone> = {
  OK: 'ok', EXCEEDS_COVER: 'danger', NO_POLICY: 'danger', EXPIRING: 'warn', NO_RATE: 'warn', SETTING_NOT_SET: 'warn',
};

/** The value held (or "at least …"), the weight, and why some lots have no value (review m7). */
function HeldCell({ row }: { row: { heldValue: string | null; held: string; unvalued: string | null } }) {
  const t = useTranslations('insurance.check');
  return (
    <div>
      <p>{row.heldValue ?? <span className="text-muted">{t('notValued')}</span>}</p>
      <p className="text-xs text-muted">{row.held}</p>
      {row.unvalued && <p className="text-xs text-muted"><span className="sr-only">{t('unvaluedTitle')}: </span>{row.unvalued}</p>}
    </div>
  );
}

function StatusBadges({ status, earlyWarning }: { status: string; earlyWarning: boolean }) {
  const t = useTranslations('insurance.check');
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{t(`statuses.${status}`)}</Badge>
      {earlyWarning && <Badge tone="warn">{t('earlyWarning')}</Badge>}
    </span>
  );
}

export function ComparisonTable({ rows }: { rows: ComparisonRowView[] }) {
  const t = useTranslations('insurance.check');
  const columns = useMemo<ColumnDef<ComparisonRowView, unknown>[]>(() => [
    {
      id: 'coverage', header: t('coverage'), enableSorting: false, meta: { label: t('coverage') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">{row.original.label}</p>
          {row.original.policies && <p className="text-xs text-muted">{row.original.policies}</p>}
          {row.original.coveredUntil && <p className="text-xs text-muted">{t('coveredUntil', { date: row.original.coveredUntil })}</p>}
        </div>
      ),
    },
    {
      id: 'held', header: t('held'), enableSorting: false, meta: { label: t('held'), align: 'right' },
      cell: ({ row }) => <HeldCell row={row.original} />,
    },
    { id: 'cover', header: t('cover'), enableSorting: false, meta: { label: t('cover'), align: 'right' }, cell: ({ row }) => row.original.cover ?? '—' },
    {
      id: 'status', header: t('status'), enableSorting: false, meta: { label: t('status') },
      cell: ({ row }) => <StatusBadges status={row.original.status} earlyWarning={row.original.earlyWarning} />,
    },
  ], [t]);
  return <DataTable columns={columns} data={rows} getRowId={(r) => r.key} caption={t('caption')} emptyText={t('empty')} />;
}

export function HistoryTable({ rows }: { rows: CheckRowView[] }) {
  const t = useTranslations('insurance.check');
  const columns = useMemo<ColumnDef<CheckRowView, unknown>[]>(() => [
    {
      id: 'date', header: t('date'), enableSorting: false, meta: { label: t('date') },
      cell: ({ row }) => (
        <div>
          <p className="tabular-nums">{row.original.date}</p>
          <p className="text-xs text-muted">{t(`triggers.${row.original.trigger}`, { ref: row.original.triggerRef ?? '' })}</p>
        </div>
      ),
    },
    { id: 'coverage', accessorKey: 'label', header: t('coverage'), enableSorting: false, meta: { label: t('coverage') } },
    {
      id: 'held', header: t('held'), enableSorting: false, meta: { label: t('held'), align: 'right' },
      cell: ({ row }) => <HeldCell row={row.original} />,
    },
    { id: 'cover', header: t('cover'), enableSorting: false, meta: { label: t('cover'), align: 'right' }, cell: ({ row }) => row.original.cover ?? '—' },
    {
      id: 'status', header: t('status'), enableSorting: false, meta: { label: t('status') },
      cell: ({ row }) => <StatusBadges status={row.original.status} earlyWarning={row.original.earlyWarning} />,
    },
  ], [t]);
  return <DataTable columns={columns} data={rows} getRowId={(r) => r.id} caption={t('historyCaption')} emptyText={t('never')} />;
}

export function PolicyList({ rows, panelTitle, children }: { rows: PolicyRowView[]; panelTitle: string; children: ReactNode }) {
  const t = useTranslations('insurance.policies');
  const tc = useTranslations('common');
  const panel = useListPanel();
  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (panel.openId) lastId.current = panel.openId; }, [panel.openId]);
  const { openId, open, replaceOpen } = panel;
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);
  const columns = useMemo<ColumnDef<PolicyRowView, unknown>[]>(() => [
    {
      id: 'policy', accessorKey: 'policyNo', header: t('policyNo'), meta: { label: t('policyNo') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">{row.original.policyNo}</p>
          <p className="text-xs text-muted">{row.original.insurer}</p>
        </div>
      ),
    },
    {
      id: 'covers', accessorKey: 'covers', header: t('scope'), enableSorting: false, meta: { label: t('scope') },
      cell: ({ row }) => (
        <div>
          <p>{t(`scopes.${row.original.scope}`)}</p>
          <p className="text-xs text-muted">{row.original.covers}</p>
        </div>
      ),
    },
    { id: 'cover', accessorKey: 'cover', header: t('coverLabel'), enableSorting: false, meta: { label: t('coverLabel'), align: 'right' } },
    { id: 'validity', accessorKey: 'validity', header: t('validity'), enableSorting: false, meta: { label: t('validity') } },
    {
      id: 'status', accessorKey: 'status', header: t('status'), meta: { label: t('status') },
      cell: ({ row }) => <Badge tone={row.original.status === 'ACTIVE' ? 'ok' : 'neutral'}>{t(`statuses.${row.original.status}`)}</Badge>,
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
        caption={t('caption')}
        emptyText={t('empty')}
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
          close: tc('close'), prev: tc('panelPrev'), next: tc('panelNext'), expand: tc('panelExpand'),
          position: (i, total) => tc('panelPosition', { index: i, total }),
        }}
      >
        {children}
      </SidePanel>
    </>
  );
}
