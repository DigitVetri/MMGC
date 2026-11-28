import { and, customers, eq, isNull, kycSecrets, sql, type DbOrTx } from '@mmgc/db';
import {
  isValidAadhaar, isValidBankAccount, isValidIfsc, isValidPan, normaliseAadhaar, normaliseIfsc, normalisePan, type KycKind,
} from '@mmgc/domain';
import { ForbiddenError, NotFoundError, ValidationError, can, encryptSecret, lookupHash, type Actor } from '@mmgc/platform';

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
  }
}

/**
 * Stores a full Aadhaar / PAN / account number in the vault (v2 ciphertext + last 4 + lookup hash). For AADHAAR and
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
  let ifsc: string | null = null;
  if (input.kind === 'BANK_ACCOUNT' && input.ifsc) {
    if (!isValidIfsc(input.ifsc)) throw new ValidationError('Enter a valid IFSC like SBIN0001234.', { ifsc: 'Enter a valid IFSC like SBIN0001234.' });
    ifsc = normaliseIfsc(input.ifsc);
  }
  const hash = lookupHash(input.kind, value);
  const last4 = value.slice(-4);
  if (input.kind !== 'BANK_ACCOUNT') {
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
      createdBy: actor.staffId,
    })
    .returning({ id: kycSecrets.id });
  return { id: row!.id, last4, lookupHash: hash };
}
