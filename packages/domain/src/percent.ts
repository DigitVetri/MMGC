export class PercentParseError extends Error {
  constructor(public readonly input: string, message: string) {
    super(message);
    this.name = 'PercentParseError';
  }
}

const PCT_RE = /^(\d+)(?:\.(\d{1,2}))?$/;

/** "2.75" -> 275 basis points. Up to 2 decimals, never negative. */
export function parsePercentToBps(input: string): number {
  const cleaned = input.replace(/[%\s]/g, '');
  const m = PCT_RE.exec(cleaned);
  if (!m) throw new PercentParseError(input, 'Enter a percentage like 3 or 2.75');
  const whole = Number(m[1]);
  const frac = Number((m[2] ?? '').padEnd(2, '0') || '0');
  return whole * 100 + frac;
}

/** 275 -> "2.75%", 300 -> "3%". */
export function formatBps(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = Math.abs(bps % 100);
  if (frac === 0) return `${whole}%`;
  return `${whole}.${frac.toString().padStart(2, '0').replace(/0$/, '')}%`;
}
