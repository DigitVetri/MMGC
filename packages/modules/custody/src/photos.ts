// Owner: Stage 4 track A (custody photos). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor, putObject } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { CustodyFileLocation, CustodyFileRef } from './types';

type S3 = Parameters<typeof putObject>[0];

/**
 * Route /custody/photos (POST multipart, I6 withIdempotency): custody.handover.give / receive / audit.run /
 * opening.register / freeze.flag as the scope needs; the payout lot-photo rules (sniffed jpeg/png/webp, ≤ 10 MB, ≤ 40 MP,
 * metadata stripped — lending's checkPhotoSize / stripPhotoMetadata); key custodyPhotoS3Key(lotId, scopeId, uuid, mime)
 * (custodyPhotoUploadInputSchema); storage first, audit row records the key.
 */
export async function uploadCustodyPhoto(
  _db: DbOrTx, _s3: S3, _actor: Actor, _input: { lotId: string; scopeId: string; file: { bytes: Uint8Array; mime: string } },
): Promise<{ key: string }> {
  return notImplemented4('a', 'uploadCustodyPhoto');
}

/**
 * The locator for vaultPhotoResponse (the one photo path): an event's photo (custody.view, branch-scoped through the lot,
 * 1-based index) or an insurance policy file (insurance.view — delegates to D's policyFileLocation). NotFound otherwise.
 */
export async function getCustodyFile(_db: DbOrTx, _actor: Actor, _ref: CustodyFileRef): Promise<CustodyFileLocation> {
  return notImplemented4('a', 'getCustodyFile');
}
