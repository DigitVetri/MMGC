'use client';
import { useCallback, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { SortingState } from '@tanstack/react-table';
import { formatSort, parseSort } from '@/lib/sort';

/** Pathnames whose panel entry was pushed by open() in this page session (resets on reload). */
const openedHere = new Set<string>();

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
      openedHere.add(pathname);
      router.push(hrefWith({ open: id }), { scroll: false });
    },
    [router, pathname, hrefWith],
  );
  const replaceOpen = useCallback(
    (id: string) => router.replace(hrefWith({ open: id }), { scroll: false }),
    [router, hrefWith],
  );
  // If this page session pushed the entry, go Back so history does not grow and a later
  // browser Back cannot reopen the panel; otherwise (deep link / reload) replace.
  const close = useCallback(() => {
    if (openedHere.delete(pathname)) router.back();
    else router.replace(hrefWith({ open: null }), { scroll: false });
  }, [router, pathname, hrefWith]);
  const setSorting = useCallback(
    (s: SortingState) => router.replace(hrefWith({ sort: formatSort(s) }), { scroll: false }),
    [router, hrefWith],
  );

  return { openId: params.get('open'), sorting, hrefWith, open, replaceOpen, close, setSorting };
}
