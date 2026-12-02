// Owner: Stage 4 track B (worker job custody-audit-watch, 20 * * * * IST). Replace the body, keep the signature.
import type { DbOrTx } from '@mmgc/db';
import { raiseDueAudits, raiseOverdueAudits, scheduleAudits } from './audits';
import { closeSettingsMissing } from './b-common';
import { raiseOpeningsToRegister } from './opening';
import type { WatchResult } from './types';

/**
 * Creates the period's audits (scheduleAudits), raises custody.auditDue in the window and custody.auditOverdue (OH) after
 * due. Also (Q14) raises custody.openingToRegister for imported open gold loans with no lot, and the MD's
 * custody.settingsMissing items for custody.audit / custody.openingLots while unset (closed once saved). Idempotent:
 * every item is deduped per audit / loan / setting, and audits are unique per (branch, period).
 */
export async function runAuditWatch(db: DbOrTx, now?: Date): Promise<WatchResult> {
  const at = now ?? new Date();
  const waitingForSettings: string[] = [];
  let raised = 0;
  let closed = 0;
  const s = await scheduleAudits(db, at);
  if (s.waitingForSettings) waitingForSettings.push('custody.audit');
  else closed += await closeSettingsMissing(db, 'custody.audit');
  raised += await raiseDueAudits(db, at);
  raised += await raiseOverdueAudits(db, at);
  const o = await raiseOpeningsToRegister(db);
  raised += o.raised;
  closed += o.closed;
  if (o.waitingForSettings) waitingForSettings.push('custody.openingLots');
  else closed += await closeSettingsMissing(db, 'custody.openingLots');
  return { raised, closed, waitingForSettings };
}
