import type { BadgeTone } from '@mmgc/ui';
import type { ImportBatchStatus, ImportIssueSeverity } from '@mmgc/domain';

export const STATUS_TONE: Record<ImportBatchStatus, BadgeTone> = {
  DRAFT: 'neutral', MAPPED: 'navy', CHECKED: 'gold', ACCEPTED: 'warn', COMMITTED: 'ok', FAILED: 'danger',
};
export const SEVERITY_TONE: Record<ImportIssueSeverity, BadgeTone> = { BLOCKER: 'danger', WARNING: 'warn', INFO: 'neutral' };
