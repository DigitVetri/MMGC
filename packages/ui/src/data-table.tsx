'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState,
} from '@tanstack/react-table';
import './table-meta';
import { cn } from './cn';

/** Stable default: a fresh [] each render makes TanStack auto-reset and re-render forever. */
const NO_SORTING: SortingState = [];
const INTERACTIVE = 'a, button, input, select, textarea, label, [role=button]';

export interface DataTableProps<T> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<T, any>[];
  data: T[];
  getRowId: (row: T) => string;
  caption: string;
  emptyText: string;
  activeRowId?: string | null;
  sorting?: SortingState;
  onSortingChange?: (s: SortingState) => void;
  onRowOpen?: (id: string) => void;
  onOrderChange?: (ids: string[]) => void;
}

export function DataTable<T>({
  columns, data, getRowId, caption, emptyText, activeRowId, sorting, onSortingChange, onRowOpen, onOrderChange,
}: DataTableProps<T>) {
  const table = useReactTable({
    data,
    columns,
    getRowId: (r) => getRowId(r),
    state: { sorting: sorting ?? NO_SORTING },
    onSortingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sorting ?? NO_SORTING) : updater;
      onSortingChange?.(next);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableSortingRemoval: true,
  });
  const rows = table.getRowModel().rows;
  const orderKey = rows.map((r) => r.id).join('|');
  const orderedIds = useMemo(() => (orderKey ? orderKey.split('|') : []), [orderKey]);
  const containerRef = useRef<HTMLDivElement>(null);
  const onOrderChangeRef = useRef(onOrderChange);
  useEffect(() => { onOrderChangeRef.current = onOrderChange; });

  useEffect(() => {
    onOrderChangeRef.current?.(orderedIds);
  }, [orderedIds]);

  useEffect(() => {
    if (!activeRowId) return;
    const el = containerRef.current?.querySelector(`[data-row-id="${CSS.escape(activeRowId)}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeRowId]);

  // A table taller or wider than its box scrolls: then the box takes keyboard focus (named by the caption) so it can be
  // scrolled without a mouse (WCAG 2.1.1; axe scrollable-region-focusable — seen on a long insurance history, laptop-s).
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data.length]);

  const colCount = columns.length;
  return (
    <div
      ref={containerRef} className="overflow-auto rounded-xl border border-line bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:max-h-[calc(100dvh-13rem)]"
      {...(scrolls ? { tabIndex: 0, role: 'region', 'aria-label': caption } : {})}
    >
      <table data-cards className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 z-10 bg-sunken text-left text-xs uppercase tracking-wide text-muted">
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((h) => {
                const dir = h.column.getIsSorted();
                const right = h.column.columnDef.meta?.align === 'right';
                const content = flexRender(h.column.columnDef.header, h.getContext());
                return (
                  <th
                    key={h.id}
                    scope="col"
                    aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}
                    className={cn('px-3 py-2.5 font-semibold', right && 'text-right')}
                  >
                    {h.column.getCanSort() ? (
                      <button
                        type="button"
                        onClick={h.column.getToggleSortingHandler()}
                        className={cn('inline-flex items-center gap-1 uppercase hover:text-ink', right && 'flex-row-reverse')}
                      >
                        {content}
                        <span aria-hidden className="text-[0.6rem]">{dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : ''}</span>
                      </button>
                    ) : (
                      content
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={colCount} className="px-3 py-10 text-center text-muted">{emptyText}</td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr
                key={row.id}
                data-row-id={row.id}
                data-active={row.id === activeRowId ? 'true' : undefined}
                tabIndex={onRowOpen ? 0 : undefined}
                onClick={onRowOpen ? (e) => {
                  if ((e.target as Element).closest?.(INTERACTIVE)) return;
                  onRowOpen(row.id);
                } : undefined}
                onKeyDown={onRowOpen ? (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onRowOpen(row.id); } : undefined}
                className={cn(
                  'scroll-mt-12 border-t border-line data-[active=true]:bg-navy-soft',
                  onRowOpen && 'cursor-pointer hover:bg-sunken focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                )}
              >
                {row.getVisibleCells().map((c) => (
                  <td
                    key={c.id}
                    data-label={c.column.columnDef.meta?.label}
                    className={cn('px-3 py-2 align-top', c.column.columnDef.meta?.align === 'right' && 'text-right tabular-nums')}
                  >
                    {flexRender(c.column.columnDef.cell, c.getContext())}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
