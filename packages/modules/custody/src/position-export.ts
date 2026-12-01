// Owner: Stage 4 track D (position export). Replace the body, keep the signature.
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented4 } from './stub';

/** goldPosition.view — the position as .xlsx (write-excel-file), audited 'custody.position_exported'. */
export async function exportPosition(_db: DbOrTx, _actor: Actor, _query: unknown): Promise<{ fileName: string; bytes: Uint8Array }> {
  return notImplemented4('d', 'exportPosition');
}
