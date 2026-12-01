// Owner: Stage 4 track A (wiring by contracts). GET one photo of a lot's custody event — through custodyFileResponse →
// vaultPhotoResponse (the one photo path: session + custody.view, branch scope in the locator, no-store, nosniff, CORP,
// sandbox CSP). getCustodyFile is track A's.
import { custodyFileResponse, photoIndex } from '@/server/vault-photo';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; eventId: string; n: string }> }) {
  const { id, eventId, n } = await params;
  return custodyFileResponse({ kind: 'custodyPhoto', lotId: id, eventId, index: photoIndex(n) });
}
