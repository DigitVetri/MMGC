// Owner: 3b track E. Vehicle record of a bike / car loan (spec §1 decision): full details, hypothecation flag, RC + insurance documents (insurance expiry through Stage 2 document expiry), status WITH_CUSTOMER / REPOSSESSED / PARKED + location, audited.
// Replace the bodies, keep the signatures (s3b-contracts-report.md appendix). Services (db, actor, input: unknown) validate
// with parseInput; functions that compose into one business transaction take Tx. I6: callers run them inside
// gatedAction's transaction; S3 / PDFs only through the document_jobs outbox.
import { notImplemented3b } from '@mmgc/domain';
import type { DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import type { VehicleView } from './types-3b';

/** vehicle.manage: records or edits the vehicle of an EMI_LOAN request / loan (vehicleDetailsSchema; vehicle_events). */
export async function saveVehicle(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ vehicleId: string }> {
  return notImplemented3b('e', 'saveVehicle');
}

/** vehicle.manage: status change `{ vehicleId, status, location, note }` (note required; audited; customer event). */
export async function setVehicleStatus(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented3b('e', 'setVehicleStatus');
}

/** loans.view: the vehicle of a loan (or of an EMI_LOAN request). */
export async function getVehicle(_db: DbOrTx, _actor: Actor, _ref: { loanId?: string; requestId?: string }): Promise<VehicleView | null> {
  return notImplemented3b('e', 'getVehicle');
}
