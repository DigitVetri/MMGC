import 'server-only';
// I-2 (Stage 3a final review): the one way a photo of gold is served — a jewel photo of an appraisal or of a loan, and a
// loan's lot reference photo. Signed-in staff with the permission (the locator checks branch scope), one cache policy
// (private, no-store), a missing object (NoSuchKey) is a 404, and no per-view audit row (gold photos are not ID images;
// ID images go through the documents route, getDocumentFile). Never a public S3 URL; errors carry no file or customer data.
import { getCustodyFile, type CustodyFileRef } from '@mmgc/custody';
import { NotFoundError, filesBucket, getObjectBytes, isNoSuchKey, type Actor, type Permission } from '@mmgc/platform';
import { authenticateRoute, contentDisposition, getFilesS3, routeError, routeTranslations } from './documents';
import { getDb } from './db';

export interface VaultPhoto {
  s3Key: string;
  mime: string;
  fileName: string;
}

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/** "1", "2" … → 1, 2 …; anything else → 0 (never a photo: the locator answers NotFound). */
export const photoIndex = (n: string): number => (/^[1-9]\d{0,2}$/.test(n) ? Number(n) : 0);

export async function vaultPhotoResponse(permission: Permission, locate: (actor: Actor) => Promise<VaultPhoto>): Promise<Response> {
  const auth = await authenticateRoute(permission);
  if (!auth.ok) return text(auth.message, auth.status);
  try {
    const f = await locate(auth.user.actor);
    const bytes = await getObjectBytes(await getFilesS3(), filesBucket(), f.s3Key);
    const image = f.mime.startsWith('image/');
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        'Content-Type': f.mime,
        'Content-Disposition': contentDisposition(image ? 'inline' : 'attachment', f.fileName),
        // Personal data: never cached, not even by this browser.
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      },
    });
  } catch (e) {
    if (e instanceof NotFoundError || isNoSuchKey(e)) {
      const t = await routeTranslations('goldLoan');
      return text(t('files.notFound'), 404);
    }
    const { status, body } = await routeError(e);
    return text(body.message, status);
  }
}

/**
 * Stage 4 entry point (contracts): a custody photo of a lot's event (custody.view) or an insurance policy file
 * (insurance.view), located by @mmgc/custody getCustodyFile (track A; the policy branch delegates to track D) and served
 * by vaultPhotoResponse — the one photo path, never a public S3 URL.
 */
export function custodyFileResponse(ref: CustodyFileRef): Promise<Response> {
  const permission: Permission = ref.kind === 'insurancePolicyFile' ? 'insurance.view' : 'custody.view';
  return vaultPhotoResponse(permission, (actor) => getCustodyFile(getDb(), actor, ref));
}
