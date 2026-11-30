import 'server-only';
import { storeQrPhoto, type QrPhoto } from '@mmgc/kyc';
import type { Actor } from '@mmgc/platform';
import type { AfterCommitTask } from './action';
import { getFilesS3 } from './documents';

/**
 * I9 + N3: stores the photo of a VERIFIED Aadhaar QR as the customer's photo AFTER the action committed (S3 put, then a
 * short transaction of its own), so the action transaction never waits on S3. The S3 client is fetched inside the task
 * (m1): an S3 outage is a failed task — logged by name + reference, and the person gets "upload the photo" — never a
 * failed registration or verification.
 */
export function qrPhotoTask(actor: Actor, customerId: string, photo: QrPhoto): Omit<AfterCommitTask, 'failedResult'> {
  return {
    name: 'customers.qrPhoto',
    run: async (db) => storeQrPhoto(db, await getFilesS3(), actor, customerId, photo),
    failureItem: {
      kind: 'customers.qrPhotoNotStored', assigneeStaffId: actor.staffId, entityType: 'customer', entityId: customerId,
      href: `/customers/${customerId}`,
    },
  };
}
