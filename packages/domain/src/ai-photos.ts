// Stage 10 · D — jewel photo match at a return (PDF §15 row 4: "Confirms the jewel being released is the jewel that was
// pledged"; §9.4 "Release photo match … protecting MMGC in any dispute"). AI only suggests; a person decides.
import { z } from 'zod';

/** ai.photoMatch (DV 10.108–10.126): whether a return needs a photo check first; the PASS and WARN lines (match %). */
export const aiPhotoMatchSchema = z.object({
  requiredAtReturn: z.boolean(), passFromPct: z.number().int().min(50).max(100), warnFromPct: z.number().int().min(0).max(100),
}).strict().refine((v) => v.warnFromPct <= v.passFromPct, 'The warning line must be at or below the pass line.');
/** ai.jewelMismatchAction (REQUIRED, MMGC's): what a photo mismatch at a return does. Unset → held for review. */
export const aiJewelMismatchActionSchema = z.object({ mode: z.enum(['HOLD_FOR_REVIEW', 'WARN_ONLY']) }).strict();

export const PHOTO_CHECK_OUTCOMES = ['PASS', 'WARN', 'MISMATCH', 'NOT_CHECKED'] as const;
export type PhotoCheckOutcome = (typeof PHOTO_CHECK_OUTCOMES)[number];
export const PHOTO_CHECK_STATUSES = ['PASS', 'NEEDS_REASON', 'HELD', 'CLEARED', 'REFUSED'] as const;
export type PhotoCheckStatus = (typeof PHOTO_CHECK_STATUSES)[number];

/** The match % (SAME: its confidence; DIFFERENT: 1 − its confidence; UNSURE: none → WARN) against the two lines. */
export function photoOutcome(r: { verdict: 'SAME' | 'DIFFERENT' | 'UNSURE'; confidence: number } | null, cfg: { passFromPct: number; warnFromPct: number }): { outcome: PhotoCheckOutcome; matchPct: number | null } {
  if (!r) return { outcome: 'NOT_CHECKED', matchPct: null };
  if (r.verdict === 'UNSURE') return { outcome: 'WARN', matchPct: null };
  const matchPct = Math.floor((r.verdict === 'SAME' ? r.confidence : 1 - r.confidence) * 100 + 1e-9);
  return { outcome: matchPct >= cfg.passFromPct ? 'PASS' : matchPct >= cfg.warnFromPct ? 'WARN' : 'MISMATCH', matchPct };
}

/** The status a new check starts in. */
export function photoCheckStatus(outcome: PhotoCheckOutcome, mismatchMode: 'HOLD_FOR_REVIEW' | 'WARN_ONLY' | null): PhotoCheckStatus {
  if (outcome === 'PASS') return 'PASS';
  if (outcome === 'MISMATCH') return mismatchMode === 'WARN_ONLY' ? 'NEEDS_REASON' : 'HELD';
  return 'NEEDS_REASON';
}
