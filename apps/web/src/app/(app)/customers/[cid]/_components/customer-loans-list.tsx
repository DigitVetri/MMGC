'use client';
// Owner: T4. A customer's loans (PDF §8.2 Loans tab): the same DataTable list as /loans, one row per loan, no grouping.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { Badge, DataTable, Money, type BadgeTone } from '@mmgc/ui';
import type { LoanStatus } from '@mmgc/domain';

const STATUS_TONE: Record<LoanStatus, BadgeTone> = { OPEN: 'ok', REVIEW: 'warn', CLOSED: 'neutral' };

/** Paise as decimal strings (bigint does not cross to the client as props in every runtime). */
export interface CustomerLoanItem {
  id: string;
  subHead: string;
  concernCode: string;
  typeLabel: string;
  status: LoanStatus;
  imported: boolean;
  loanDate: string | null;
  principal: string;
  /** Pending principal + pending interest. */
  totalDue: string;
  asOf: string | null;
  /** The balance could not be read from the loan's events (shown as zero, flagged). */
  unreadable: boolean;
  /** Imported loans still on their sheet figures: why, e.g. "Scheme not assigned yet". */
  pendingNote: string | null;
  /** The loan page, when the viewer may open it. */
  href: string | null;
}

export function CustomerLoansList({ rows }: { rows: CustomerLoanItem[] }) {
  const t = useTranslations('customer360');
  const tc = useTranslations('common');
  const [sorting, setSorting] = useState<SortingState>([]);

  const columns = useMemo<ColumnDef<CustomerLoanItem, unknown>[]>(() => [
    {
      id: 'subHead', accessorKey: 'subHead', header: t('loans.subHead'), meta: { label: t('loans.subHead') },
      sortingFn: (a, b) => a.original.subHead.localeCompare(b.original.subHead, 'en', { numeric: true, sensitivity: 'base' }),
      cell: ({ row }) => (
        <div>
          {row.original.href ? (
            <Link href={row.original.href} className="inline-flex min-h-11 items-center font-medium tabular-nums text-accent-ink underline underline-offset-2 sm:min-h-0">
              {row.original.subHead}
            </Link>
          ) : <p className="font-medium tabular-nums text-ink">{row.original.subHead}</p>}
          <p className="text-xs text-muted">{row.original.concernCode} · {row.original.typeLabel}</p>
        </div>
      ),
    },
    {
      id: 'loanDate', accessorFn: (r) => r.loanDate ?? '', header: t('loans.loanDate'), meta: { label: t('loans.loanDate') },
      cell: ({ row }) => <span className="tabular-nums">{row.original.loanDate ?? '—'}</span>,
    },
    {
      id: 'principal', header: t('loans.principal'), enableSorting: false, meta: { label: t('loans.principal'), align: 'right' },
      cell: ({ row }) => <Money paise={row.original.principal} />,
    },
    {
      id: 'totalDue', header: t('loans.totalDue'), enableSorting: false, meta: { label: t('loans.totalDue'), align: 'right' },
      cell: ({ row }) => {
        const l = row.original;
        if (l.unreadable) return <Badge tone="danger">{t('loans.unreadable')}</Badge>;
        return (
          <div>
            <Money paise={l.totalDue} className="font-semibold" />
            {l.asOf && <p className="text-xs text-muted">{t('loans.asOf', { date: l.asOf })}</p>}
            {l.pendingNote && <p className="text-xs text-muted">{l.pendingNote}</p>}
          </div>
        );
      },
    },
    {
      id: 'status', header: t('loans.status'), enableSorting: false, meta: { label: t('loans.status') },
      cell: ({ row }) => (
        <div className="flex flex-wrap justify-end gap-1 sm:justify-start">
          <Badge tone={STATUS_TONE[row.original.status]}>{t(`loanStatus.${row.original.status}`)}</Badge>
          {row.original.imported && <Badge>{t('header.imported')}</Badge>}
        </div>
      ),
    },
  ], [t]);

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      caption={t('loans.tableCaption')}
      emptyText={t('loans.empty')}
      numberLabel={tc('number')}
      sorting={sorting}
      onSortingChange={setSorting}
    />
  );
}
