'use client';
// Owner: 3b track A. Today's receipts (F1 list: a table on wide screens, cards below 640 px via DataTable); a row opens
// the receipt page. Only non-personal values reach the URL (the receipt id).
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge, DataTable, Money } from '@mmgc/ui';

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

export function ReceiptsTable({ rows, caption }: { rows: ReceiptWire[]; caption: string }) {
  const t = useTranslations('payments');
  const router = useRouter();
  const columns: ColumnDef<ReceiptWire>[] = [
    { id: 'receipt', header: t('list.receipt'), accessorKey: 'receiptNo', cell: ({ row }) => (
      <a href={`/payments/${row.original.paymentId}`} className="font-medium text-accent underline underline-offset-2">{row.original.receiptNo}</a>
    ) },
    { id: 'loan', header: t('list.loan'), accessorKey: 'subHead' },
    { id: 'customer', header: t('list.customer'), accessorFn: (r) => `${r.customerName} · ${r.customerCid}` },
    { id: 'mode', header: t('list.mode'), accessorKey: 'mode', cell: ({ row }) => t(`modes.${row.original.mode}`) },
    { id: 'amount', header: t('list.amount'), accessorFn: (r) => Number(BigInt(r.amountPaise) / 100n), meta: { align: 'right' },
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2">
          <Money paise={row.original.amountPaise} />
          {row.original.reversed && <Badge tone="danger">{t('list.reversed')}</Badge>}
        </span>
      ) },
    { id: 'by', header: t('list.receivedBy'), accessorKey: 'receivedByName' },
  ];
  return (
    <DataTable columns={columns} data={rows} getRowId={(r) => r.paymentId} caption={caption} emptyText={t('list.empty')}
      onRowOpen={(id) => router.push(`/payments/${id}`)} />
  );
}
