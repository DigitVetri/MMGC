/** Param string with `open` removed and keys sorted, for comparing list state. */
export function paramsSnapshot(search: string): string {
  const p = new URLSearchParams(search);
  p.delete('open');
  p.sort();
  return p.toString();
}

/** Back is safe only if open() pushed an entry and the other params have not changed since. */
export function shouldGoBack(snapshot: string | undefined, currentSearch: string): boolean {
  return snapshot !== undefined && snapshot === paramsSnapshot(currentSearch);
}
