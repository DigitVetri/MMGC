import { aiCalls, type DbOrTx } from '@mmgc/db';
import type { AiCallContext } from './types';

export type AiPurpose = 'DOCUMENT_EXTRACT' | 'COLUMN_MAPPING' | 'ISSUE_EXPLAIN';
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

/** One ai_calls row. Never throws: a logging failure must not hide the AI result (it is reported to stderr by code only). */
export async function logAiCall(db: DbOrTx, l: AiCallLog): Promise<void> {
  try {
    await db.insert(aiCalls).values({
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
    });
  } catch (e) {
    console.error('[ai] could not log the call', { name: (e as Error)?.name, code: (e as { code?: string })?.code });
  }
}
