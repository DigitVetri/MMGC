// Owner: Stage 4 track D (insurance policies). Replace the bodies, keep the signatures.
import type { DbOrTx } from '@mmgc/db';
import type { Actor, putObject } from '@mmgc/platform';
import { notImplemented4 } from './stub';
import type { CustodyFileLocation, PolicyRow } from './types';

type S3 = Parameters<typeof putObject>[0];

/** insurance.manage — a new policy (savePolicyInputSchema; an edit withdraws the replaced one in the same transaction). Audited. */
export async function savePolicy(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<{ policyId: string }> {
  return notImplemented4('d', 'savePolicy');
}

/** insurance.manage — withdraw with a reason (withdrawPolicyInputSchema), once. Audited. */
export async function withdrawPolicy(_db: DbOrTx, _actor: Actor, _input: unknown): Promise<void> {
  return notImplemented4('d', 'withdrawPolicy');
}

/** insurance.view — every policy, active first. */
export async function listPolicies(_db: DbOrTx, _actor: Actor): Promise<PolicyRow[]> {
  return notImplemented4('d', 'listPolicies');
}

/** insurance.manage — route /custody/insurance/upload: the policy document (PDF / image, ≤ 10 MB, sniffed) into the vault. */
export async function uploadPolicyFile(
  _db: DbOrTx, _s3: S3, _actor: Actor, _input: { policyId: string; file: { bytes: Uint8Array; mime: string } },
): Promise<{ key: string }> {
  return notImplemented4('d', 'uploadPolicyFile');
}

/** insurance.view — where a policy's file is (A's getCustodyFile delegates here). NotFound when it has none. */
export async function policyFileLocation(_db: DbOrTx, _actor: Actor, _policyId: string): Promise<CustodyFileLocation> {
  return notImplemented4('d', 'policyFileLocation');
}
