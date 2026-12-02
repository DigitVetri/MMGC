'use client';
// Owner: Stage 4 track B. One group of audits (cards on phones); a row opens the audit's page.
import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import type { AuditRow } from '@mmgc/custody';
import { Badge, type BadgeTone, Card, CardHeader, DataTable } from '@mmgc/ui';
import { istDayTime } from './_components/dates';

export type AuditView = AuditRow & { branchCode: string };

export const STATUS_TONE: Record<AuditRow['status'], BadgeTone> = {
  SCHEDULED: 'warn', IN_PROGRESS: 'navy', AWAITING_COUNTERSIGN: 'gold', COMPLETED: 'ok', CANCELLED: 'neutral',
};

export function AuditsTable({ title, rows, empty }: { title: string; rows: AuditView[]; empty: string }) {
  const t = useTranslations('audits');
  const router = useRouter();
  const cols = useMemo<ColumnDef<AuditView, unknown>[]>(() => [
    { id: 'ref', accessorKey: 'ref', header: t('ref'), enableSorting: false, meta: { label: t('ref') }, cell: ({ row }) => <span className="font-mono font-medium">{row.original.ref}</span> },
    { id: 'branch', accessorKey: 'branchCode', header: t('branch'), enableSorting: false, meta: { label: t('branch') } },
    { id: 'period', accessorKey: 'periodKey', header: t('period'), enableSorting: false, meta: { label: t('period') } },
    { id: 'status', header: t('status'), enableSorting: false, meta: { label: t('status') }, cell: ({ row }) => <Badge tone={STATUS_TONE[row.original.status]}>{t(`statuses.${row.original.status}`)}</Badge> },
    { id: 'due', header: t('dueBy'), enableSorting: false, meta: { label: t('dueBy') }, cell: ({ row }) => <span className="tabular-nums">{istDayTime(row.original.dueAt)}</span> },
    { id: 'by', header: t('startedBy'), enableSorting: false, meta: { label: t('startedBy') }, cell: ({ row }) => row.original.startedByName ?? '—' },
  ], [t]);
  return (
    <Card>
      <CardHeader title={title} />
      <DataTable columns={cols} data={rows} getRowId={(r) => r.id} caption={title} emptyText={empty} onRowOpen={(id) => router.push(`/custody/audits/${id}`)} />
    </Card>
  );
}
