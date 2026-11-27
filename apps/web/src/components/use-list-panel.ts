'use client';
import { useCallback, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { SortingState } from '@tanstack/react-table';
import { formatSort, parseSort } from '@/lib/sort';

/**
 * List + side-panel state in the URL.
 * - open(id) pushes a history entry, so Back closes the panel (F2).
 * - replaceOpen(id) is used for ↑/↓ so history is not flooded.
 * - Navigation never scrolls the list.
 */
export function useListPanel() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const paramString = params.toString();

  const hrefWith = useCallback(
    (updates: Record<string, string | null>) => {
      const p = new URLSearchParams(paramString);
      for (const [k, v] of Object.entries(updates)) {
        if (v === null) p.delete(k);
        else p.set(k, v);
      }
      const qs = p.toString();
      return qs ? `${pathname}?${qs}` : pathname;
    },
    [paramString, pathname],
  );

  const sorting = useMemo(() => parseSort(params.get('sort')), [params]);

  return {
    openId: params.get('open'),
    sorting,
    hrefWith,
    open: (id: string) => router.push(hrefWith({ open: id }), { scroll: false }),
    replaceOpen: (id: string) => router.replace(hrefWith({ open: id }), { scroll: false }),
    close: () => router.push(hrefWith({ open: null }), { scroll: false }),
    setSorting: (s: SortingState) => router.replace(hrefWith({ sort: formatSort(s) }), { scroll: false }),
  };
}
