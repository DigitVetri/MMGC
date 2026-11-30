// Owner: 3a track F. Reference photo n (1-based) of the loan's gold lot (loans.view, branch-scoped; I-2: the one photo helper).
import { getLoanFile } from '@mmgc/lending';
import { getDb } from '@/server/db';
import { photoIndex, vaultPhotoResponse } from '@/server/vault-photo';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  const { id, n } = await params;
  return vaultPhotoResponse('loans.view', (actor) => getLoanFile(getDb(), actor, id, { kind: 'lotPhoto', index: photoIndex(n) }));
}
