/**
 * Params that belong to the item open in the panel rather than to the list (e.g. the Customer 360's `tab` and its
 * timeline page `before`). They are ignored when comparing list state and dropped when the panel closes.
 */
export interface PanelParamOptions {
  /** Owned by the open item: cleared on open and close, ignored by the Back decision. */
  panelParams?: readonly string[];
  /** Cleared when ↑/↓ (or another row) switches the open item; the rest of panelParams are kept (same tab). */
  dropOnSwitch?: readonly string[];
}

/** Param string with `open` (and any panel-owned params) removed and keys sorted, for comparing list state. */
export function paramsSnapshot(search: string, panelParams: readonly string[] = []): string {
  const p = new URLSearchParams(search);
  p.delete('open');
  for (const k of panelParams) p.delete(k);
  p.sort();
  return p.toString();
}

/** Back is safe only if open() pushed an entry and the other params have not changed since. */
export function shouldGoBack(snapshot: string | undefined, currentSearch: string, panelParams: readonly string[] = []): boolean {
  return snapshot !== undefined && snapshot === paramsSnapshot(currentSearch, panelParams);
}

/** URL updates for opening, switching (↑/↓) and closing the panel. */
export function panelUpdates(
  kind: 'open' | 'switch' | 'close', id: string | null, { panelParams = [], dropOnSwitch = [] }: PanelParamOptions,
): Record<string, string | null> {
  const updates: Record<string, string | null> = { open: kind === 'close' ? null : id };
  for (const k of kind === 'switch' ? dropOnSwitch : panelParams) updates[k] = null;
  return updates;
}
