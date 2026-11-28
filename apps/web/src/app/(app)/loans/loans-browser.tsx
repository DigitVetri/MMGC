'use client';
// Owner: 3a track F. Loans list: server-paged / server-sorted, search by POST, side panel over the list (F1/F2).
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { Alert, Badge, Button, DataTable, Input, Money, SidePanel, buttonClass, type BadgeTone } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';
import { loanHref } from '@/lib/loan-links';
import { searchLoansAction } from './actions';
import type { LoanListItem, LoanPageData, LoanStatusFilter } from './list-rows';

export const LOAN_STATUS_TONE: Record<LoanListItem['status'], BadgeTone> = { OPEN: 'ok', REVIEW: 'warn', CLOSED: 'neutral' };

export function LoansBrowser({
  initial, status, panelTitle, panelSubtitle, children,
}: {
  /** The unsearched page for the URL's ?page=&sort=&status= (server-rendered). */
  initial: LoanPageData;
  status: LoanStatusFilter | null;
  panelTitle: string;
  panelSubtitle?: string;
  children: ReactNode;
}) {
  const t = useTranslations();
  const panel = useListPanel();
  const { openId, open, replaceOpen, sorting, hrefWith } = panel;
  const sort = sorting[0] ? { id: sorting[0].id, desc: sorting[0].desc } : null;
  const sortKey = sort ? `${sort.id}.${sort.desc}` : '';

  const [text, setText] = useState('');
  const [search, setSearch] = useState<{ text: string; page: number } | null>(null);
  const [result, setResult] = useState<LoanPageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = useCallback((q: { text: string; page: number }) => {
    startTransition(async () => {
      const r = await searchLoansAction({ text: q.text, page: q.page, sort, status });
      startTransition(() => {
        if (r.status === 'ok' && r.data) { setResult(r.data); setError(null); }
        else if (r.status === 'error') setError(r.message);
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sortKey stands for sort
  }, [sortKey, status]);
  useEffect(() => { if (search) run(search); }, [search, run]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const v = text.trim();
    if (v === '') { setSearch(null); setResult(null); setError(null); return; }
    setSearch({ text: v, page: 1 });
  };
  const clear = () => { setText(''); setSearch(null); setResult(null); setError(null); };

  const data = search && result ? result : initial;
  const rows = data.rows;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.id));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (openId) lastId.current = openId; }, [openId]);
  const onRowOpen = useCallback((id: string) => (openId ? replaceOpen(id) : open(id)), [openId, open, replaceOpen]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);

  const columns = useMemo<ColumnDef<LoanListItem, unknown>[]>(() => [
    {
      id: 'subHead', accessorKey: 'subHead', header: t('goldLoan.list.loanNo'), meta: { label: t('goldLoan.list.loanNo') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium tabular-nums text-ink">{row.original.subHead}</p>
          <p className="text-xs text-muted">{row.original.concernCode} · {t(`loanTypes.${row.original.type}`)}</p>
        </div>
      ),
    },
    {
      id: 'customer', header: t('goldLoan.list.customer'), enableSorting: false, meta: { label: t('goldLoan.list.customer') },
      cell: ({ row }) => (
        <div>
          <p className="text-ink">{row.original.customerName}</p>
          <p className="text-xs tabular-nums text-muted">{row.original.customerCid}</p>
        </div>
      ),
    },
    {
      id: 'loanDate', accessorFn: (r) => r.loanDate ?? '', header: t('goldLoan.list.loanDate'), meta: { label: t('goldLoan.list.loanDate') },
      cell: ({ row }) => <span className="tabular-nums">{row.original.loanDate ?? '—'}</span>,
    },
    {
      id: 'principal', header: t('goldLoan.list.principal'), enableSorting: false, meta: { label: t('goldLoan.list.principal'), align: 'right' },
      cell: ({ row }) => <Money paise={row.original.principalPaise} />,
    },
    {
      id: 'status', header: t('goldLoan.list.status'), enableSorting: false, meta: { label: t('goldLoan.list.status') },
      cell: ({ row }) => (
        <div className="flex flex-wrap justify-end gap-1 sm:justify-start">
          <Badge tone={LOAN_STATUS_TONE[row.original.status]}>{t(`goldLoan.loanStatus.${row.original.status}`)}</Badge>
          {row.original.source === 'IMPORT' && <Badge>{t('goldLoan.list.imported')}</Badge>}
        </div>
      ),
    },
  ], [t]);

  const index = openId ? order.indexOf(openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const goPage = (p: number) => { if (search) setSearch({ ...search, page: p }); };
  const statusHref = (s: LoanStatusFilter | null) => hrefWith({ status: s, page: null, open: null });

  return (
    <>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('goldLoan.list.statusFilter')}>
        {([null, 'OPEN', 'REVIEW', 'CLOSED'] as const).map((s) => (
          <Link
            key={s ?? 'all'} href={statusHref(s)} scroll={false} aria-current={status === s ? 'page' : undefined}
            className={buttonClass(status === s ? 'primary' : 'secondary', 'sm')}
          >
            {s ? t(`goldLoan.loanStatus.${s}`) : t('goldLoan.list.all')}
          </Link>
        ))}
      </div>
      <form method="post" role="search" onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="loan-search">{t('goldLoan.list.searchLabel')}</label>
        <Input
          id="loan-search" name="q" type="search" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off"
          placeholder={t('goldLoan.list.searchPlaceholder')} className="max-w-sm" aria-describedby="loan-search-hint"
        />
        <Button type="submit" variant="secondary" disabled={pending} aria-busy={pending}>{t('goldLoan.list.searchButton')}</Button>
        {search && <Button variant="ghost" onClick={clear}>{t('goldLoan.list.clearSearch')}</Button>}
        <p id="loan-search-hint" className="w-full text-xs text-muted">{t('goldLoan.list.searchHint')}</p>
      </form>
      {error && <Alert tone="danger">{error}</Alert>}
      <p className="text-sm text-muted" role="status" aria-live="polite">
        {search ? t('goldLoan.list.searchResults', { count: data.total, q: search.text }) : t('goldLoan.list.count', { count: data.total })}
      </p>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption={t('goldLoan.title')}
        emptyText={search ? t('goldLoan.list.noMatches') : t('goldLoan.list.empty')}
        numberLabel={t('common.number')}
        activeRowId={openId}
        sorting={sorting}
        onSortingChange={panel.setSorting}
        onRowOpen={onRowOpen}
        onOrderChange={onOrderChange}
      />
      {pages > 1 && (
        <nav aria-label={t('goldLoan.list.pagination')} className="flex flex-wrap items-center gap-2">
          {search ? (
            <>
              <Button variant="secondary" size="sm" disabled={data.page <= 1 || pending} onClick={() => goPage(data.page - 1)}>{t('goldLoan.list.prevPage')}</Button>
              <span className="text-sm tabular-nums text-muted">{t('goldLoan.list.pageOf', { page: data.page, pages })}</span>
              <Button variant="secondary" size="sm" disabled={data.page >= pages || pending} onClick={() => goPage(data.page + 1)}>{t('goldLoan.list.nextPage')}</Button>
            </>
          ) : (
            <>
              {data.page > 1 ? (
                <Link className={buttonClass('secondary', 'sm')} href={hrefWith({ page: String(data.page - 1), open: null })} scroll={false}>{t('goldLoan.list.prevPage')}</Link>
              ) : <span className={buttonClass('secondary', 'sm', 'pointer-events-none opacity-50')} aria-disabled="true">{t('goldLoan.list.prevPage')}</span>}
              <span className="text-sm tabular-nums text-muted">{t('goldLoan.list.pageOf', { page: data.page, pages })}</span>
              {data.page < pages ? (
                <Link className={buttonClass('secondary', 'sm')} href={hrefWith({ page: String(data.page + 1), open: null })} scroll={false}>{t('goldLoan.list.nextPage')}</Link>
              ) : <span className={buttonClass('secondary', 'sm', 'pointer-events-none opacity-50')} aria-disabled="true">{t('goldLoan.list.nextPage')}</span>}
            </>
          )}
        </nav>
      )}
      <SidePanel
        open={!!openId}
        title={panelTitle}
        subtitle={panelSubtitle}
        expandHref={openId ? loanHref(openId) : undefined}
        restoreFocusSelector={lastId.current ? `[data-row-id="${CSS.escape(lastId.current)}"]` : undefined}
        onClose={panel.close}
        onPrev={prevId ? () => replaceOpen(prevId) : undefined}
        onNext={nextId ? () => replaceOpen(nextId) : undefined}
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
