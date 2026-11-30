import type { DbOrTx } from '@mmgc/db';
import { ClaudeAiProvider } from './claude';
import type { AiProvider } from './types';

/** AI is off until ANTHROPIC_API_KEY is set (spec §1). Returns null when off — callers then use the manual path. */
export function getAiProvider(db: DbOrTx): AiProvider | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  return new ClaudeAiProvider({ db, apiKey });
}
