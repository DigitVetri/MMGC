// Owner: 3a track F. Reference photo n (1-based) of the loan's gold lot.
import { loanFileResponse, photoIndex } from '../../file-response';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  const { id, n } = await params;
  return loanFileResponse(id, { kind: 'lotPhoto', index: photoIndex(n) });
}
