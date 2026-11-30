// Owner: 3a track F. A document linked to the loan (agreement, appraisal slip, payout receipt, proof). Downloads.
import { loanFileResponse } from '../../file-response';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; documentId: string }> }) {
  const { id, documentId } = await params;
  return loanFileResponse(id, { kind: 'document', documentId }, { download: true });
}
