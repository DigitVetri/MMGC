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

/** 275 -> "2.75%", 300 -> "3%", -50 -> "-0.5%". Basis points must be an integer. */
export function formatBps(bps: number): string {
  if (!Number.isInteger(bps)) throw new RangeError('Basis points must be a whole number');
  const sign = bps < 0 ? '-' : '';
  const abs = Math.abs(bps);
  const whole = Math.trunc(abs / 100);
  const frac = abs % 100;
  if (frac === 0) return `${sign}${whole}%`;
  return `${sign}${whole}.${frac.toString().padStart(2, '0').replace(/0$/, '')}%`;
}
