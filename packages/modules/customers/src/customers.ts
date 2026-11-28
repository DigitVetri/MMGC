// Owner: T2 (Customers & registration).
import type { Db, DbOrTx } from '@mmgc/db';
import type { Actor } from '@mmgc/platform';
import { notImplemented } from './not-implemented';
import type {
  CustomerDetail, CustomerListQuery, CustomerListRow, DedupeInput, DuplicateCandidate, KycMaskedRow, Page, PhoneInput, RevealKycInput,
} from './types';

/**
 * Registers a customer in one transaction: CID from the counter, phones (+ phone hashes), vault entries, risk flags
 * (AADHAAR_UNVERIFIED, DUPLICATE_OVERRIDDEN), customer_events REGISTERED, audit 'customer.registered' (masked).
 * Permission customers.create; branch defaults to the actor's. `input` is RegisterCustomerInput (validated here).
 */
export async function registerCustomer(_db: Db, _actor: Actor, _input: unknown): Promise<{ customerId: string; cid: string }> {
  return notImplemented('T2', 'registerCustomer');
}

/** Edits details (UpdateCustomerInput); audited before/after; StaleEditError when `expectedVersion` is old. customers.edit. */
export async function updateCustomer(_db: Db, _actor: Actor, _customerId: string, _input: unknown, _expectedVersion: number): Promise<void> {
  return notImplemented('T2', 'updateCustomer');
}

/** By uuid or CID, within the actor's branch scope (NotFoundError outside it). customers.view. */
export async function getCustomer(_db: DbOrTx, _actor: Actor, _idOrCid: string): Promise<CustomerDetail> {
  return notImplemented('T2', 'getCustomer');
}

/** Server-paged, server-sorted, branch-scoped list and search (q / phone come from a POST body). customers.view. */
export async function listCustomers(_db: DbOrTx, _actor: Actor, _query: CustomerListQuery): Promise<Page<CustomerListRow>> {
  return notImplemented('T2', 'listCustomers');
}

/** Duplicate warning before save (spec §2.1.7). Looks across all branches. customers.create. */
export async function findDuplicateCandidates(_db: DbOrTx, _actor: Actor, _input: DedupeInput): Promise<DuplicateCandidate[]> {
  return notImplemented('T2', 'findDuplicateCandidates');
}

export async function addCustomerPhone(_db: Db, _actor: Actor, _customerId: string, _phone: PhoneInput): Promise<{ id: string }> {
  return notImplemented('T2', 'addCustomerPhone');
}

export async function updateCustomerPhone(_db: Db, _actor: Actor, _phoneId: string, _patch: Partial<PhoneInput>): Promise<void> {
  return notImplemented('T2', 'updateCustomerPhone');
}

/** Current masked vault rows for a customer. customers.view. */
export async function listKycMasked(_db: DbOrTx, _actor: Actor, _customerId: string): Promise<KycMaskedRow[]> {
  return notImplemented('T2', 'listKycMasked');
}

/**
 * kyc.reveal (COMPLIANCE only): decrypts one vault value after a typed reason. Writes audit 'kyc.revealed'
 * (kind + last4 + reason, never the value) and customer_events KYC_REVEALED.
 * Returns `{ secret }` — a denylisted key, so the value is masked wherever a result is stored or logged. The web action
 * must NOT use idempotency storage (`gatedAction({ permission: 'kyc.reveal', idempotency: false }, …)`): a reveal is
 * read-only apart from its audit row, and its result must never be persisted.
 */
export async function revealKycSecret(_db: Db, _actor: Actor, _input: RevealKycInput): Promise<{ secret: string }> {
  return notImplemented('T2', 'revealKycSecret');
}
