import { aiCalls, type DbOrTx } from '@mmgc/db';
import type { AiCallContext } from './types';

export type AiPurpose = 'DOCUMENT_EXTRACT' | 'COLUMN_MAPPING' | 'ISSUE_EXPLAIN' | 'SCHEME_SUGGEST' | 'PHOTO_MATCH' | 'NOTE_STRUCTURE' | 'BRIEF_WRITE' | 'ASK_ROUTE';
export type AiOutcome = 'OK' | 'ERROR' | 'TIMEOUT' | 'INVALID_OUTPUT';

export interface AiCallLog {
  purpose: AiPurpose;
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  outcome: AiOutcome;
  latencyMs: number;
  /** A short code (error class / stop reason), never a message. */
  errorCode?: string | null;
  ctx?: AiCallContext;
}

/**
 * One ai_calls row. Never throws: a logging failure must not hide the AI result (it is reported to stderr by code only).
 * m8: the insert runs in its own savepoint (its own transaction on the pool), so a failure inside a caller's transaction
 * (a keyed action) rolls back only the log row, never the caller's work.
 */
export async function logAiCall(db: DbOrTx, l: AiCallLog): Promise<void> {
  try {
    await db.transaction((sp) => sp.insert(aiCalls).values({
      purpose: l.purpose,
      provider: l.provider,
      model: l.model,
      tokensIn: Math.max(0, Math.trunc(l.tokensIn)),
      tokensOut: Math.max(0, Math.trunc(l.tokensOut)),
      outcome: l.outcome,
      latencyMs: Math.max(0, Math.round(l.latencyMs)),
      errorCode: l.errorCode ? l.errorCode.slice(0, 60) : null,
      actorStaffId: l.ctx?.actorStaffId ?? null,
      entityType: l.ctx?.entityType ?? null,
      entityId: l.ctx?.entityId ?? null,
    }));
  } catch (e) {
    const err = e as { name?: string; code?: string; cause?: { code?: string } } | null;
    console.error('[ai] could not log the call', { name: err?.name, code: err?.code ?? err?.cause?.code });
  }
}
