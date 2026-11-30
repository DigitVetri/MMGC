// Owner: 3a track D. Serves a payout's payment proof (PDFs download unless ?inline=1) to Accounts / the checker (payout.prepare or payout.check).
import { NextResponse } from 'next/server';
import { getPayoutProofFile } from '@mmgc/lending';
import { DomainError } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { authenticateRoute, getFilesS3 } from '@/server/documents';
import { proofResponseHeaders } from '../../proof-http';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ payoutId: string }> }) {
  const { payoutId } = await params;
  const auth = await authenticateRoute(['payout.prepare', 'payout.check']);
  if (!auth.ok) return new NextResponse(null, { status: auth.status });
  const { actor } = auth.user;
  try {
    const f = await getPayoutProofFile(getDb(), await getFilesS3(), actor, payoutId);
    const inline = new URL(req.url).searchParams.get('inline') === '1';
    return new NextResponse(Buffer.from(f.bytes), { headers: proofResponseHeaders(f.mime, f.name, inline) });
  } catch (e) {
    if (e instanceof DomainError) return new NextResponse(null, { status: 404 });
    console.error('[payout] proof read failed', { name: e instanceof Error ? e.name : typeof e });
    return new NextResponse(null, { status: 500 });
  }
}
