// Owner: 3a track B. Streams a jewel photo from the vault to a signed-in user who may see the appraisal (branch-scoped).
import { getAppraisal } from '@mmgc/lending';
import { DomainError, filesBucket, getObjectBytes, s3FromEnv } from '@mmgc/platform';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';

export const dynamic = 'force-dynamic';

const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; jewelId: string; n: string }> }) {
  const { id, jewelId, n } = await params;
  let key: string | undefined;
  try {
    const user = await requireUser({ permission: 'customers.view', forAction: true });
    const a = await getAppraisal(getDb(), user.actor, id);
    const index = /^[1-9][0-9]?$/.test(n) ? Number(n) - 1 : -1;
    key = a.jewels.find((j) => j.id === jewelId)?.photoKeys[index];
  } catch (e) {
    if (e instanceof DomainError) return notFound();
    throw e;
  }
  if (!key) return notFound();
  const bytes = await getObjectBytes(s3FromEnv(), filesBucket(), key);
  const type = MIME[key.slice(key.lastIndexOf('.') + 1)] ?? 'application/octet-stream';
  return new Response(Buffer.from(bytes), {
    headers: {
      'Content-Type': type,
      // Personal data: kept only in this browser's private cache; never by a shared proxy.
      'Cache-Control': 'private, max-age=300',
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
