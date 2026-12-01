// Owner: Stage 4 track B (worker job custody-audit-watch, 20 * * * * IST). Replace the body, keep the signature.
import type { DbOrTx } from '@mmgc/db';
import { notImplemented4 } from './stub';
import type { WatchResult } from './types';

/** Creates the period's audits (scheduleAudits), raises custody.auditDue in the window and custody.auditOverdue (OH) after due. */
export async function runAuditWatch(_db: DbOrTx, _now?: Date): Promise<WatchResult> {
  return notImplemented4('b', 'runAuditWatch');
}
