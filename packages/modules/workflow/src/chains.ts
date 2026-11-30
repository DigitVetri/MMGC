// Owner: 3a track C (Workflow engine). Replace the bodies, keep the signatures.
import type { Db, DbOrTx } from '@mmgc/db';
import { notImplemented3a } from '@mmgc/domain';
import type { Actor } from '@mmgc/platform';
import type { ChainVersionRow } from './types';

/** The current (highest) chain version of a request type, or a given version. NotFoundError when missing. */
export async function getChain(_db: DbOrTx, _requestType: string, _version?: number): Promise<ChainVersionRow> {
  return notImplemented3a('C', 'getChain');
}

/** Every version, newest first (workflow.manage). */
export async function listChainVersions(_db: DbOrTx, _actor: Actor, _requestType: string): Promise<ChainVersionRow[]> {
  return notImplemented3a('C', 'listChainVersions');
}

/**
 * Appends a chain version (workflow.manage, MD). `definition` is validated with chainDefinitionSchema; StaleEditError
 * when `expectedVersion` is not current. Audit 'workflow.chain_version_added' with before/after. Open requests keep
 * the version they were raised under.
 */
export async function addChainVersion(
  _db: Db,
  _actor: Actor,
  _requestType: string,
  _definition: unknown,
  _expectedVersion: number,
  _note?: string,
): Promise<{ version: number }> {
  return notImplemented3a('C', 'addChainVersion');
}
