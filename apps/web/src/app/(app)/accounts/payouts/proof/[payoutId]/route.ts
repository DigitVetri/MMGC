// Owner: 3a track D. Shows a payout's payment proof to Accounts / the checker (payout.prepare or payout.check).
import { NextResponse } from 'next/server';
import { getPayoutProofFile } from '@mmgc/lending';
import { DomainError, can } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { routeActor } from '../../route-auth';
import { payoutS3 } from '../../s3';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ payoutId: string }> }) {
  const { payoutId } = await params;
  const actor = await routeActor();
  if (!actor) return new NextResponse(null, { status: 401 });
  if (!can(actor, 'payout.prepare') && !can(actor, 'payout.check')) return new NextResponse(null, { status: 404 });
  try {
    const f = await getPayoutProofFile(getDb(), await payoutS3(), actor, payoutId);
    return new NextResponse(Buffer.from(f.bytes), {
      headers: {
        'content-type': f.mime,
        'content-disposition': `inline; filename="${f.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof DomainError) return new NextResponse(null, { status: 404 });
    console.error('[payout] proof read failed', { name: e instanceof Error ? e.name : typeof e });
    return new NextResponse(null, { status: 500 });
  }
}
