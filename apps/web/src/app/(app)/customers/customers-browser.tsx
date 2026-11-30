'use client';
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ColumnDef } from '@tanstack/react-table';
import { parseCid } from '@mmgc/domain';
import { Alert, Badge, Button, DataTable, Input, Money, SidePanel, buttonClass } from '@mmgc/ui';
import { useListPanel } from '@/components/use-list-panel';
import { searchCustomersAction } from './actions';
import { CUSTOMERS_SEARCH_KEY, browserStorages, ensureClientPiiOwner } from './client-pii';
import type { CustomerListItem, CustomerPageData } from './list-rows';

/** Search text is kept per browser tab (sessionStorage), so Back from a customer's full page keeps the search. */
const readSearch = () => { try { return browserStorages().session?.getItem(CUSTOMERS_SEARCH_KEY) ?? ''; } catch { return ''; } };
const writeSearch = (v: string) => {
  try {
    const s = browserStorages().session;
    if (v) s?.setItem(CUSTOMERS_SEARCH_KEY, v); else s?.removeItem(CUSTOMERS_SEARCH_KEY);
  } catch { /* blocked */ }
};

export const CUSTOMER_PANEL_PARAMS = ['tab', 'before'] as const;
export const CUSTOMER_PANEL_SWITCH_DROPS = ['before'] as const;
/** Below Tailwind's `sm` (640 px) the panel would be full-screen anyway; a row tap opens the full page instead. */
const isPhoneWidth = () => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 639.98px)').matches === true;

/**
 * Customers list: server-paged / server-sorted, search by POST, side panel over the list (F2).
 * The panel body is the `children` slot (T4 mounts the Customer 360 panel there).
 */
export function CustomersBrowser({
  staffId, initial, panelTitle, panelSubtitle, children,
}: {
  /** Signed-in staff member: a different person on this device first clears the previous one's search and drafts. */
  staffId: string;
  /** The unfiltered page for the URL's ?page=&sort= (server-rendered). */
  initial: CustomerPageData;
  panelTitle: string;
  panelSubtitle?: string;
  children: ReactNode;
}) {
  const t = useTranslations();
  const router = useRouter();
  // The Customer 360 in the panel keeps its tab and timeline page in the URL: both belong to the open customer.
  // ↑/↓ keeps the tab but drops the timeline page (`before` is a position in the previous customer's timeline).
  const panel = useListPanel({ panelParams: CUSTOMER_PANEL_PARAMS, dropOnSwitch: CUSTOMER_PANEL_SWITCH_DROPS });
  const { openId, open, replaceOpen, sorting, hrefWith } = panel;
  const sort = sorting[0] ? { id: sorting[0].id, desc: sorting[0].desc } : null;
  const sortKey = sort ? `${sort.id}.${sort.desc}` : '';

  const [text, setText] = useState('');
  const [search, setSearch] = useState<{ text: string; page: number } | null>(null);
  const [result, setResult] = useState<CustomerPageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = useCallback((q: { text: string; page: number }) => {
    startTransition(async () => {
      const r = await searchCustomersAction({ text: q.text, page: q.page, sort });
      startTransition(() => {
        if (r.status === 'ok' && r.data) { setResult(r.data); setError(null); }
        else if (r.status === 'error') setError(r.message);
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sortKey stands for sort
  }, [sortKey]);

  // Restore the tab's search once, after hydration.
  useEffect(() => {
    const { local, session } = browserStorages();
    ensureClientPiiOwner(local, session, staffId);
    const saved = readSearch();
    if (saved) { setText(saved); setSearch({ text: saved, page: 1 }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on mount
  }, []);
  // Re-run the active search when it or the sort changes.
  useEffect(() => { if (search) run(search); }, [search, run]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const v = text.trim();
    writeSearch(v);
    if (v === '') { setSearch(null); setResult(null); setError(null); return; }
    setSearch({ text: v, page: 1 });
  };
  const clear = () => { setText(''); writeSearch(''); setSearch(null); setResult(null); setError(null); };

  const data = search && result ? result : initial;
  const rows = data.rows;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  const [order, setOrder] = useState<string[]>(() => rows.map((r) => r.cid));
  const lastId = useRef<string | null>(null);
  useEffect(() => { if (openId) lastId.current = openId; }, [openId]);
  const onRowOpen = useCallback((id: string) => {
    // Phones get the full Customer 360 page (the search stays in this tab's sessionStorage, so Back keeps it).
    if (isPhoneWidth()) { router.push(`/customers/${encodeURIComponent(id)}`); return; }
    if (openId) replaceOpen(id); else open(id);
  }, [openId, open, replaceOpen, router]);
  const onOrderChange = useCallback((ids: string[]) => setOrder(ids), []);

  const columns = useMemo<ColumnDef<CustomerListItem, unknown>[]>(() => [
    { id: 'sno', accessorKey: 'legacySno', header: t('customers.sno'), enableSorting: false, meta: { label: t('customers.sno') }, cell: ({ row }) => row.original.legacySno ?? '—' },
    {
      // Server sorts CIDs numerically; the numeric accessor keeps the page in the same order.
      id: 'cid', accessorFn: (r) => parseCid(r.cid) ?? 0, header: t('customers.cid'), meta: { label: t('customers.cid') },
      cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.cid}</span>,
    },
    {
      id: 'name', accessorFn: (r) => r.fullName.toLowerCase(), header: t('customers.name'), meta: { label: t('customers.name') },
      cell: ({ row }) => (
        <div>
          <p className="font-medium text-ink">{row.original.fullName}</p>
          {row.original.nickname && <p className="text-xs text-muted">{row.original.nickname}</p>}
        </div>
      ),
    },
    {
      id: 'phone', header: t('customers.phone'), enableSorting: false, meta: { label: t('customers.phone') },
      cell: ({ row }) => <span className="tabular-nums">{row.original.phoneMasked ?? '—'}</span>,
    },
    { id: 'branch', accessorKey: 'branchName', header: t('customers.branch'), enableSorting: false, meta: { label: t('customers.branch') } },
    { id: 'loans', accessorKey: 'loans', header: t('customers.loans'), enableSorting: false, meta: { label: t('customers.loans'), align: 'right' } },
    {
      id: 'outstanding', header: t('customers.outstanding'), enableSorting: false, meta: { label: t('customers.outstanding'), align: 'right' },
      cell: ({ row }) => (
        <span className="inline-flex flex-col items-end">
          <Money paise={row.original.outstandingPaise} />
          {row.original.unreadableLoans > 0 && (
            <span className="text-xs text-warn-ink">{t('customers.unreadableLoans', { count: row.original.unreadableLoans })}</span>
          )}
        </span>
      ),
    },
    {
      id: 'risk', header: t('customers.risk'), enableSorting: false, meta: { label: t('customers.risk') },
      cell: ({ row }) => (
        <div className="flex flex-wrap justify-end gap-1 sm:justify-start">
          {row.original.riskFlags.map((f) => <Badge key={f} tone="warn">{t(`customers.riskFlags.${f}`)}</Badge>)}
        </div>
      ),
    },
  ], [t]);

  const index = openId ? order.indexOf(openId) : -1;
  const prevId = index > 0 ? order[index - 1] : undefined;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : undefined;
  const goPage = (p: number) => { if (search) setSearch({ ...search, page: p }); };

  return (
    <>
      <form method="post" role="search" onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="customer-search">{t('customers.searchLabel')}</label>
        <Input
          id="customer-search" name="q" type="search" value={text} onChange={(e) => setText(e.target.value)}
          placeholder={t('customers.searchPlaceholder')} className="max-w-sm" autoComplete="off" aria-describedby="customer-search-hint"
        />
        <Button type="submit" variant="secondary" disabled={pending} aria-busy={pending}>{t('customers.searchButton')}</Button>
        {search && <Button variant="ghost" onClick={clear}>{t('customers.clearSearch')}</Button>}
        <p id="customer-search-hint" className="w-full text-xs text-muted">{t('customers.searchHint')}</p>
      </form>
      {error && <Alert tone="danger">{error}</Alert>}
      <p className="text-sm text-muted" role="status" aria-live="polite">
        {search ? t('customers.searchResults', { count: data.total, q: search.text }) : t('customers.count', { count: data.total })}
      </p>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.cid}
        caption={t('customers.title')}
        emptyText={search ? t('customers.noMatches') : t('customers.empty')}
        numberLabel={t('common.number')}
        activeRowId={openId}
        sorting={sorting}
        onSortingChange={panel.setSorting}
        onRowOpen={onRowOpen}
        onOrderChange={onOrderChange}
      />
      {pages > 1 && (
        <nav aria-label={t('customers.pagination')} className="flex flex-wrap items-center gap-2">
          {search ? (
            <>
              <Button variant="secondary" size="sm" disabled={data.page <= 1 || pending} onClick={() => goPage(data.page - 1)}>{t('customers.prevPage')}</Button>
              <span className="text-sm tabular-nums text-muted">{t('customers.pageOf', { page: data.page, pages })}</span>
              <Button variant="secondary" size="sm" disabled={data.page >= pages || pending} onClick={() => goPage(data.page + 1)}>{t('customers.nextPage')}</Button>
            </>
          ) : (
            <>
              {data.page > 1 ? (
                <Link className={buttonClass('secondary', 'sm')} href={hrefWith({ page: String(data.page - 1), open: null })} scroll={false}>{t('customers.prevPage')}</Link>
              ) : <span className={buttonClass('secondary', 'sm', 'pointer-events-none opacity-50')} aria-disabled="true">{t('customers.prevPage')}</span>}
              <span className="text-sm tabular-nums text-muted">{t('customers.pageOf', { page: data.page, pages })}</span>
              {data.page < pages ? (
                <Link className={buttonClass('secondary', 'sm')} href={hrefWith({ page: String(data.page + 1), open: null })} scroll={false}>{t('customers.nextPage')}</Link>
              ) : <span className={buttonClass('secondary', 'sm', 'pointer-events-none opacity-50')} aria-disabled="true">{t('customers.nextPage')}</span>}
            </>
          )}
        </nav>
      )}
      <SidePanel
        open={!!openId}
        title={panelTitle}
        subtitle={panelSubtitle}
        expandHref={openId ? `/customers/${encodeURIComponent(openId)}` : undefined}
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
