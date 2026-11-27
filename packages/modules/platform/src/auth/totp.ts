import { authenticator } from 'otplib';

const ISSUER = 'MMGC-360';

export const newTotpSecret = () => authenticator.generateSecret();

export const totpUri = (secret: string, label: string) => authenticator.keyuri(label, ISSUER, secret);

/** Returns the 30-second time step the code belongs to (±1 step), or null. */
export function matchTotpStep(secret: string, code: string, nowMs: number = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const delta = authenticator.clone({ epoch: nowMs, window: 1 }).checkDelta(code, secret);
  if (delta === null) return null;
  return Math.floor(nowMs / 30_000) + delta;
}
