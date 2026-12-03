'use client';
// Owner: 3b track A. Today's receipts (F1 list: a table on wide screens, cards below 640 px via DataTable); a row opens
// the receipt page. Only non-personal values reach the URL (the receipt id).
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge, DataTable, Money } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';

export interface ReceiptWire {
  paymentId: string;
  receiptNo: string;
  subHead: string;
  customerName: string;
  customerCid: string;
  mode: 'CASH' | 'UPI' | 'BANK';
  amountPaise: string;
  receivedByName: string;
  reversed: boolean;
}

/** Money sorts on the exact paise (bigint), never a float. */
const byPaise = (a: string, b: string) => { const x = BigInt(a); const y = BigInt(b); return x < y ? -1 : x > y ? 1 : 0; };

/**
 * Final review P-M11: every column has its phone-card label (meta.label); the receipt link is a client-side Link with a
 * 44 px target; the sort headers work (the sort lives in the URL, ?sort=).
 */
export function ReceiptsTable({ rows, caption }: { rows: ReceiptWire[]; caption: string }) {
  const t = useTranslations('payments');
  const router = useRouter();
  const { sorting, setSorting } = useListPanel();
  const columns: ColumnDef<ReceiptWire>[] = [
    { id: 'receipt', header: t('list.receipt'), meta: { label: t('list.receipt') }, accessorKey: 'receiptNo', cell: ({ row }) => (
      <Link href={`/payments/${row.original.paymentId}`} className="inline-flex min-h-11 items-center font-medium tabular-nums text-accent underline underline-offset-2">
        {row.original.receiptNo}
      </Link>
    ) },
    { id: 'loan', header: t('list.loan'), meta: { label: t('list.loan') }, accessorKey: 'subHead', cell: ({ row }) => <span className="tabular-nums">{row.original.subHead}</span> },
    { id: 'customer', header: t('list.customer'), meta: { label: t('list.customer') }, accessorFn: (r) => `${r.customerName} · ${r.customerCid}` },
    { id: 'mode', header: t('list.mode'), meta: { label: t('list.mode') }, accessorKey: 'mode', cell: ({ row }) => t(`modes.${row.original.mode}`) },
    { id: 'amount', header: t('list.amount'), accessorKey: 'amountPaise', meta: { label: t('list.amount'), align: 'right' },
      sortingFn: (a, b) => byPaise(a.original.amountPaise, b.original.amountPaise),
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2">
          <Money paise={row.original.amountPaise} />
          {row.original.reversed && <Badge tone="danger">{t('list.reversed')}</Badge>}
        </span>
      ) },
    { id: 'by', header: t('list.receivedBy'), meta: { label: t('list.receivedBy') }, accessorKey: 'receivedByName' },
  ];
  return (
    <DataTable columns={columns} data={rows} getRowId={(r) => r.paymentId} caption={caption} emptyText={t('list.empty')}
      sorting={sorting} onSortingChange={setSorting} onRowOpen={(id) => router.push(`/payments/${id}`)} />
  );
}
