'use client';
import { useCallback, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { SortingState } from '@tanstack/react-table';
import { panelUpdates, paramsSnapshot, shouldGoBack, type PanelParamOptions } from '@/lib/list-panel';
import { formatSort, parseSort } from '@/lib/sort';

/** Pathname -> params snapshot (minus `open`) at the time open() pushed an entry in this page session. */
const openedHere = new Map<string, string>();

/**
 * List + side-panel state in the URL.
 * - open(id) pushes a history entry, so Back closes the panel (F2).
 * - replaceOpen(id) is used for ↑/↓ so history is not flooded.
 * - close() goes Back when open() pushed the entry, else replaces.
 * - Navigation never scrolls the list.
 * - options.panelParams: params owned by the open item (cleared on open / close, ignored by the Back decision);
 *   options.dropOnSwitch: the subset cleared when ↑/↓ moves to another item.
 */
export function useListPanel(options: PanelParamOptions = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const paramString = params.toString();
  // Callers pass literals; key the memo on their contents so a new array each render does not churn callbacks.
  const panelKey = (options.panelParams ?? []).join(',');
  const switchKey = (options.dropOnSwitch ?? []).join(',');
  const panelParams = useMemo(() => (panelKey ? panelKey.split(',') : []), [panelKey]);
  const opts = useMemo<PanelParamOptions>(
    () => ({ panelParams, dropOnSwitch: switchKey ? switchKey.split(',') : [] }), [panelParams, switchKey],
  );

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
      openedHere.set(pathname, paramsSnapshot(paramString, panelParams));
      router.push(hrefWith(panelUpdates('open', id, opts)), { scroll: false });
    },
    [router, pathname, paramString, hrefWith, panelParams, opts],
  );
  const replaceOpen = useCallback(
    (id: string) => router.replace(hrefWith(panelUpdates('switch', id, opts)), { scroll: false }),
    [router, hrefWith, opts],
  );
  // If this page session pushed the entry, go Back so history does not grow and a later
  // browser Back cannot reopen the panel; otherwise (deep link / reload) replace.
  const close = useCallback(() => {
    const snapshot = openedHere.get(pathname);
    openedHere.delete(pathname);
    if (shouldGoBack(snapshot, paramString, panelParams)) router.back();
    else router.replace(hrefWith(panelUpdates('close', null, opts)), { scroll: false });
  }, [router, pathname, paramString, hrefWith, panelParams, opts]);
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
