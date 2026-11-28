// Owner: 3a track F. Photo n (1-based) of a jewel in the loan's gold lot.
import { loanFileResponse, photoIndex } from '../../../../file-response';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; jewelId: string; n: string }> }) {
  const { id, jewelId, n } = await params;
  return loanFileResponse(id, { kind: 'jewelPhoto', jewelId, index: photoIndex(n) });
}
