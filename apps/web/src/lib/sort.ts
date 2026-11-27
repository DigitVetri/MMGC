import type { SortingState } from '@tanstack/react-table';

export function parseSort(s: string | null | undefined): SortingState {
  const m = /^([\w-]+)\.(asc|desc)$/.exec(s ?? '');
  return m ? [{ id: m[1]!, desc: m[2] === 'desc' }] : [];
}

export function formatSort(s: SortingState): string | null {
  const first = s[0];
  return first ? `${first.id}.${first.desc ? 'desc' : 'asc'}` : null;
}
