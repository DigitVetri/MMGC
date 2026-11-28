/** Nominee share typed as a percentage ("33.33") -> basis points (3333); null unless 0.01..100 with ≤ 2 decimals. */
export function parseSharePercent(input: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bps >= 1 && bps <= 10000 ? bps : null;
}

/** 3333 -> "33.33", 5000 -> "50", 1250 -> "12.5". */
export function formatShareBps(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = String(bps % 100).padStart(2, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}
