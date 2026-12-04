// Stage 7 · E: an approval refused by the funding check rolls back (with the action's transaction); the Banker's shortfall
// item is raised after it, on a connection of its own.
import 'server-only';
import { raiseFundingShortfall } from '@mmgc/funding';
import { FundingShortError } from '@mmgc/workflow';
import { getDb } from '@/server/db';

export async function withFundingShortfall<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof FundingShortError) await raiseFundingShortfall(getDb(), e);
    throw e;
  }
}
