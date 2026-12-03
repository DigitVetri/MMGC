// Owner: Stage 5 track A. The badge tone of a takeover status.
import type { BadgeTone } from '@mmgc/ui';

export function statusTone(s: string): BadgeTone {
  if (s === 'CLOSED') return 'ok';
  if (s === 'CANCELLED') return 'neutral';
  if (s === 'IN_RECOVERY' || s === 'BACKED_OUT') return 'danger';
  if (s === 'DRAFT' || s === 'SUBMITTED') return 'warn';
  return 'navy';
}
