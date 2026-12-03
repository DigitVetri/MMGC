// Owner: Stage 4 track D (wiring by contracts). GET an insurance policy's document through custodyFileResponse →
// vaultPhotoResponse (insurance.view). The locator is getCustodyFile → D's policyFileLocation.
import { custodyFileResponse } from '@/server/vault-photo';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return custodyFileResponse({ kind: 'insurancePolicyFile', policyId: id });
}
