import type { ComplaintStatus } from '@mmgc/domain';
import type { BadgeTone } from '@mmgc/ui';

/** Badge colour per complaint status (plain module: shared by server and client components). */
export const STATUS_TONE: Record<ComplaintStatus, BadgeTone> = { OPEN: 'warn', IN_PROGRESS: 'navy', RESOLVED: 'ok', CLOSED: 'neutral' };
