// Stage 5 contracts (implemented; cross-stage hook): Stage 6 replaces the body with a real legal-recovery case (stage6
// contracts, `openRecoveryCaseFromTakeover`). Until then an approved takeover loss is handed to the MDs as an action
// item (takeover.recoveryHandOff, dismissible). Called inside the loss-completing transaction (before its audit row).
import type { Tx } from '@mmgc/db';
import { createActionItem } from '@mmgc/platform';

export interface RecoveryHandOffInput {
  takeoverId: string;
  takeoverRef: string;
  branchId: string;
  lossRequestId: string;
  amountPaise: bigint;
}

export async function openRecoveryCaseFromTakeover(tx: Tx, input: RecoveryHandOffInput): Promise<{ recoveryCaseId: string | null }> {
  await createActionItem(tx, {
    kind: 'takeover.recoveryHandOff', assigneeRole: 'MD', entityType: 'takeover', entityId: input.takeoverId, href: `/takeovers/${input.takeoverId}`,
    params: { ref: input.takeoverRef }, dedupeKey: `takeover.recoveryHandOff:${input.takeoverId}`,
  });
  return { recoveryCaseId: null };
}
