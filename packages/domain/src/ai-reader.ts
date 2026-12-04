// Stage 10 · A — the document reader's rules (PDF §15 row 1: "fills the fields with a confidence score"; "Low-confidence
// fields are never saved silently; a person always confirms what AI has read").
import { z } from 'zod';

/** At or above: shown as read. Below: marked red and must be ticked. */
export const AI_RED_BELOW = 0.9;
/** Below: left blank — the person types it from the document. */
export const AI_BLANK_BELOW = 0.6;
/** Always typed by the person, never filled from the read (a wrong digit sends money to someone else). */
export const AI_RETYPE_FIELDS = ['accountNumber', 'amountRupees', 'loanAmountRupees', 'closingAmountRupees'] as const;

/** ai.readLimits (DV): reads per staff member per day (the hourly limit is customers.limits.aiReadsPerHour). */
export const aiReadLimitsSchema = z.object({ perDay: z.number().int().min(1).max(5_000) }).strict();
/** ai.accuracy (DV): a document type pauses for the month when more than pauseAbovePct of its fields were corrected, once
 *  at least minFields were read. */
export const aiAccuracySchema = z.object({ pauseAbovePct: z.number().int().min(1).max(100), minFields: z.number().int().min(1).max(10_000) }).strict();

/** How a confirmed value compares with what AI read (both normalised: trimmed, spaces collapsed, upper case). */
export const normaliseAiValue = (v: string | null | undefined) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
