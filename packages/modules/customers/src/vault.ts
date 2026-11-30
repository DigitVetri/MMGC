import { and, customers, eq, isLockNotAvailable, isNull, kycSecrets, sql, type DbOrTx } from '@mmgc/db';
import {
  UPI_ID_PATTERN, isValidAadhaar, isValidBankAccount, isValidIfsc, isValidPan, normaliseAadhaar, normaliseIfsc, normalisePan, normaliseUpiId, upiIdParts,
  type KycKind,
} from '@mmgc/domain';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, can, encryptSecret, lookupHash, type Actor } from '@mmgc/platform';

/** Associated data binding a vault ciphertext to its row (spec §2.2: customer id + kind). */
export const vaultAad = (customerId: string, kind: KycKind) => `kyc:${customerId}:${kind}`;

export interface StoreKycSecretInput {
  customerId: string;
  kind: KycKind;
  /** Full value as typed / read (spaces allowed). Validated per kind. */
  value: string;
  /** BANK_ACCOUNT only. */
  ifsc?: string | null;
  bankName?: string | null;
}

function canonical(kind: KycKind, value: string): string {
  switch (kind) {
    case 'AADHAAR':
      if (!isValidAadhaar(value)) throw new ValidationError('Enter a valid 12-digit Aadhaar number.', { aadhaarNumber: 'Enter a valid 12-digit Aadhaar number.' });
      return normaliseAadhaar(value);
    case 'PAN':
      if (!isValidPan(value)) throw new ValidationError('Enter a valid PAN like ABCPE1234F.', { pan: 'Enter a valid PAN like ABCPE1234F.' });
      return normalisePan(value);
    case 'BANK_ACCOUNT': {
      if (!isValidBankAccount(value)) throw new ValidationError('Enter a bank account number of 9 to 18 digits.', { accountNumber: 'Enter a bank account number of 9 to 18 digits.' });
      return value.replace(/[\s-]+/g, '');
    }
    case 'UPI_ID':
      if (!UPI_ID_PATTERN.test(value.trim())) throw new ValidationError('Enter the UPI id, like name@bank.', { upiId: 'Enter the UPI id, like name@bank.' });
      return normaliseUpiId(value);
  }
}

/** Advisory lock key of the identity vault (the audit chain uses 727360001). */
const IDENTITY_VAULT_LOCK = 727360002;

/**
 * m5: serialises the import commit's identity re-check with every other way an Aadhaar / PAN / account number enters
 * the vault (registration, edit, document confirmation), so neither side can miss the other's uncommitted number.
 * - 'WRITE' (shared; many writers at once): taken before a writer's duplicate check and again in storeKycSecret (a
 *   transaction re-takes its own lock freely). Waits at most 5 seconds for an import commit, then "Another change is
 *   being saved". Inside the caller's transaction (outside one it only waits for a running commit).
 * - 'COMMIT_CHECK' (exclusive): the import commit, before it re-checks its numbers; it waits for the writers already
 *   running to commit, and new writers wait for it, so after it the writers' duplicate checks see the imported numbers.
 * Lock order (no deadlocks): CID counter row → identity vault → audit chain. Registration and the import commit take the
 * counter first; edits and document confirmation never take the counter; nobody writes an audit row before taking this.
 */
export async function lockIdentityVault(db: DbOrTx, mode: 'WRITE' | 'COMMIT_CHECK'): Promise<void> {
  if (mode === 'COMMIT_CHECK') {
    await db.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(IDENTITY_VAULT_LOCK))})`);
    return;
  }
  try {
    // A savepoint, so a timeout does not abort the caller's transaction; the lock stays with it until it ends.
    await db.transaction(async (sp) => {
      await sp.execute(sql`SET LOCAL lock_timeout = '5s'`);
      await sp.execute(sql`select pg_advisory_xact_lock_shared(${sql.raw(String(IDENTITY_VAULT_LOCK))})`);
      await sp.execute(sql`SET LOCAL lock_timeout TO DEFAULT`);
    });
  } catch (e) {
    if (isLockNotAvailable(e)) throw new ConflictError('Another change is being saved; try again in a moment.');
    throw e;
  }
}

/**
 * Stores a full Aadhaar / PAN / account number / UPI id in the vault (v2 ciphertext + last 4 + lookup hash). For AADHAAR and
 * PAN the previous current value is superseded (history kept); bank accounts accumulate. Does NOT write audit or
 * timeline rows — the calling service does (never with the value). Run inside the caller's transaction.
 * Needs customers.create or customers.edit for the customer's branch (ForbiddenError without either permission;
 * NotFoundError for a customer outside the actor's branch, as getCustomerRef).
 */
export async function storeKycSecret(db: DbOrTx, actor: Actor, input: StoreKycSecretInput): Promise<{ id: string; last4: string; lookupHash: string }> {
  if (!can(actor, 'customers.create') && !can(actor, 'customers.edit')) throw new ForbiddenError();
  const [customer] = await db.select({ branchId: customers.branchId }).from(customers).where(eq(customers.id, input.customerId));
  const branchId = customer?.branchId;
  if (!branchId || (!can(actor, 'customers.create', { branchId }) && !can(actor, 'customers.edit', { branchId }))) {
    throw new NotFoundError('This customer was not found.');
  }
  const value = canonical(input.kind, input.value);
  await lockIdentityVault(db, 'WRITE');
  let ifsc: string | null = null;
  if (input.kind === 'BANK_ACCOUNT' && input.ifsc) {
    if (!isValidIfsc(input.ifsc)) throw new ValidationError('Enter a valid IFSC like SBIN0001234.', { ifsc: 'Enter a valid IFSC like SBIN0001234.' });
    ifsc = normaliseIfsc(input.ifsc);
  }
  const hash = lookupHash(input.kind, value);
  const upi = input.kind === 'UPI_ID' ? upiIdParts(value) : null;
  const last4 = upi ? upi.last4 : value.slice(-4);
  // Bank accounts and UPI ids accumulate (a customer may have several); Aadhaar and PAN replace the current one.
  if (input.kind !== 'BANK_ACCOUNT' && input.kind !== 'UPI_ID') {
    await db
      .update(kycSecrets)
      .set({ supersededAt: sql`now()` })
      .where(and(eq(kycSecrets.customerId, input.customerId), eq(kycSecrets.kind, input.kind), isNull(kycSecrets.supersededAt)));
  }
  const [row] = await db
    .insert(kycSecrets)
    .values({
      customerId: input.customerId,
      kind: input.kind,
      ciphertext: encryptSecret(value, vaultAad(input.customerId, input.kind)),
      last4,
      lookupHash: hash,
      ifsc,
      bankName: input.kind === 'BANK_ACCOUNT' ? (input.bankName?.trim() || null) : null,
      upiHandle: upi?.handle ?? null,
      createdBy: actor.staffId,
    })
    .returning({ id: kycSecrets.id });
  return { id: row!.id, last4, lookupHash: hash };
}
