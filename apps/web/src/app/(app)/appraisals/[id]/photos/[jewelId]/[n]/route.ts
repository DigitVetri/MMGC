// Owner: 3a track B. Photo n (1-based) of a jewel of an appraisal, to a signed-in user who may see the appraisal
// (customers.view, branch-scoped by getAppraisal). I-2: the one photo helper (same cache policy and 404 rule as the loan's).
import { getAppraisal, photoMimeOfKey } from '@mmgc/lending';
import { NotFoundError } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { photoIndex, vaultPhotoResponse } from '@/server/vault-photo';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; jewelId: string; n: string }> }) {
  const { id, jewelId, n } = await params;
  return vaultPhotoResponse('customers.view', async (actor) => {
    const index = photoIndex(n);
    const jewel = (await getAppraisal(getDb(), actor, id)).jewels.find((j) => j.id === jewelId);
    const key = index > 0 ? jewel?.photoKeys[index - 1] : undefined;
    if (!jewel || !key) throw new NotFoundError('This file was not found.');
    return { s3Key: key, mime: photoMimeOfKey(key), fileName: `jewel-${jewel.lineNo}-${key.slice(key.lastIndexOf('/') + 1)}` };
  });
}
