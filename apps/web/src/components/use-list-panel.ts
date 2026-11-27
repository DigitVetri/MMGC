'use client';
import { useCallback, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { SortingState } from '@tanstack/react-table';
import { paramsSnapshot, shouldGoBack } from '@/lib/list-panel';
import { formatSort, parseSort } from '@/lib/sort';

/** Pathname -> params snapshot (minus `open`) at the time open() pushed an entry in this page session. */
const openedHere = new Map<string, string>();

/**
 * List + side-panel state in the URL.
 * - open(id) pushes a history entry, so Back closes the panel (F2).
 * - replaceOpen(id) is used for ↑/↓ so history is not flooded.
 * - close() goes Back when open() pushed the entry, else replaces.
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

  const sorting = useMemo(() => parseSort(new URLSearchParams(paramString).get('sort')), [paramString]);

  const open = useCallback(
    (id: string) => {
      openedHere.set(pathname, paramsSnapshot(paramString));
      router.push(hrefWith({ open: id }), { scroll: false });
    },
    [router, pathname, paramString, hrefWith],
  );
  const replaceOpen = useCallback(
    (id: string) => router.replace(hrefWith({ open: id }), { scroll: false }),
    [router, hrefWith],
  );
  // If this page session pushed the entry, go Back so history does not grow and a later
  // browser Back cannot reopen the panel; otherwise (deep link / reload) replace.
  const close = useCallback(() => {
    const snapshot = openedHere.get(pathname);
    openedHere.delete(pathname);
    if (shouldGoBack(snapshot, paramString)) router.back();
    else router.replace(hrefWith({ open: null }), { scroll: false });
  }, [router, pathname, paramString, hrefWith]);
  const setSorting = useCallback(
    (s: SortingState) => router.replace(hrefWith({ sort: formatSort(s) }), { scroll: false }),
    [router, hrefWith],
  );

  const openId = params.get('open');
  // Panel closed by other means (e.g. browser Back): forget the pushed-entry flag.
  useEffect(() => {
    if (openId === null) openedHere.delete(pathname);
  }, [openId, pathname]);

  return { openId, sorting, hrefWith, open, replaceOpen, close, setSorting };
}
