// Stage 8 · F — re-KYC by risk level (PDF §13.3 "Verified documents, periodic re-KYC reminders").
import { z } from 'zod';

export const KYC_RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type KycRiskLevel = (typeof KYC_RISK_LEVELS)[number];

/** kyc.refresh (REQUIRED, 8#9): how many months after the last KYC each risk level is due again. */
export const kycRefreshSchema = z.object({
  monthsByRisk: z.object({ LOW: z.number().int().min(1).max(240), MEDIUM: z.number().int().min(1).max(240), HIGH: z.number().int().min(1).max(240) }).strict(),
}).strict();
export type KycRefresh = z.infer<typeof kycRefreshSchema>;
/** Reminders start this many days before the due date (DV 8.272). */
export const REKYC_REMIND_DAYS = 30;

/** The date `months` calendar months after `iso` (the 31st → the month's last day). */
export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12); const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
