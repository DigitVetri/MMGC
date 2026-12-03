// Stage 5 · A — a lender's own payment accounts (spec §4.1; DV 5.033, 5.034). Recorded unverified by one Accounts person
// with a proof (passbook page, cancelled-cheque photo or UPI screenshot), verified by another (service + DB). The full
// number / UPI id is encrypted; only the last 4 (and the bank / UPI handle) are shown. A change is a new account and the
// old one retired with a reason. Lender payouts (track B) go only to a verified, live account.
import { and, asc, eq, isNull, lenderPaymentAccounts, lenders, type DbOrTx } from '@mmgc/db';
import { recordLenderAccountInputSchema, retireLenderAccountInputSchema, verifyLenderAccountInputSchema } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem,
  encryptSecret, keyedHash, normaliseLookupValue, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import type { LenderAccountView } from './types';

/** The S3 key of a lender account proof: lender-accounts/<lenderId>/<uuid>.<ext> (DB CHECK). */
export const LENDER_ACCOUNT_PROOF_KEY = /^lender-accounts\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505' || (e as { cause?: { code?: string } } | null)?.cause?.code === '23505';

/** BANK: digits only; UPI: lower-case "name@handle". */
function normalised(kind: 'BANK' | 'UPI', value: string): string {
  return normaliseLookupValue(kind === 'BANK' ? 'BANK_ACCOUNT' : 'UPI_ID', value);
}

export const maskLenderAccount = (a: { kind: 'BANK' | 'UPI'; last4: string; upiHandle: string | null }) =>
  a.kind === 'BANK' ? `•••• ${a.last4}` : `••${a.last4}@${a.upiHandle ?? ''}`;

/** lenderAccounts.record — BANK (IFSC + number) or UPI id, with its proof; recorded unverified. */
export async function recordLenderAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string }> {
  assertCan(actor, 'lenderAccounts.record');
  const inp = parseInput(recordLenderAccountInputSchema, input);
  const m = LENDER_ACCOUNT_PROOF_KEY.exec(inp.proofFileKey);
  if (!m || m[1] !== inp.lenderId) throw new ValidationError('Upload the proof of this account again (the file does not belong to this lender).');
  let value: string; let last4: string; let upiHandle: string | null = null;
  if (inp.kind === 'BANK') {
    value = normalised('BANK', inp.accountNumber);
    last4 = value.slice(-4);
  } else {
    value = normalised('UPI', inp.upiId);
    const at = value.lastIndexOf('@');
    const local = at > 0 ? value.slice(0, at) : '';
    upiHandle = at > 0 ? value.slice(at + 1) : '';
    if (!/^[a-z0-9._-]{1,256}$/.test(local) || !/^[a-z][a-z0-9]{1,63}$/.test(upiHandle)) throw new ValidationError('A UPI id looks like name@bank.');
    last4 = local.slice(-4);
  }
  try {
    return await db.transaction(async (tx) => {
      const [l] = await tx.select({ id: lenders.id, name: lenders.name, status: lenders.status }).from(lenders).where(eq(lenders.id, inp.lenderId));
      if (!l) throw new NotFoundError('This lender was not found.');
      if (l.status === 'INACTIVE') throw new ValidationError('This lender is inactive; no account is recorded for it.');
      const [a] = await tx.insert(lenderPaymentAccounts).values({
        lenderId: l.id, kind: inp.kind, holderName: inp.holderName,
        ciphertext: encryptSecret(value, `lender-account:${l.id}:${inp.kind}`),
        lookupHash: keyedHash(`LENDER_${inp.kind}`, value), last4,
        ifsc: inp.kind === 'BANK' ? inp.ifsc : null, bankName: inp.kind === 'BANK' ? inp.bankName : null, upiHandle,
        proofFileKey: inp.proofFileKey, recordedBy: actor.staffId,
      }).returning({ id: lenderPaymentAccounts.id });
      await createActionItem(tx, {
        kind: 'lenders.accountToVerify', assigneeRole: 'ACCOUNTS', entityType: 'lender_payment_account', entityId: a!.id,
        href: `/lenders/${l.id}`, params: { lender: l.name }, dedupeKey: `lenders.accountToVerify:${a!.id}`,
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'lender_account.recorded', entityType: 'lender_payment_account', entityId: a!.id,
        after: { lenderId: l.id, kind: inp.kind, last4, ifsc: inp.kind === 'BANK' ? inp.ifsc : null }, ip: actor.ip,
      });
      return { accountId: a!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('This account is already recorded for this lender.');
    throw e;
  }
}

async function lockAccount(tx: DbOrTx, accountId: string) {
  const [a] = await tx.select().from(lenderPaymentAccounts).where(eq(lenderPaymentAccounts.id, accountId)).for('update');
  if (!a) throw new NotFoundError('This account was not found.');
  return a;
}

/** lenderAccounts.verify — another Accounts person (DV 5.033). */
export async function verifyLenderAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string }> {
  assertCan(actor, 'lenderAccounts.verify');
  const inp = parseInput(verifyLenderAccountInputSchema, input);
  return db.transaction(async (tx) => {
    const a = await lockAccount(tx, inp.accountId);
    if (a.retiredAt) throw new ValidationError('This account was retired; it cannot be verified.');
    if (a.verifiedBy) throw new ValidationError('This account is already verified.');
    assertDifferentPeople(a.recordedBy, actor.staffId, 'record and verify the same account');
    await tx.update(lenderPaymentAccounts).set({ verifiedBy: actor.staffId, verifiedAt: new Date(), version: a.version + 1 }).where(eq(lenderPaymentAccounts.id, a.id));
    await completeActionItemsByDedupeKey(tx, `lenders.accountToVerify:${a.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'lender_account.verified', entityType: 'lender_payment_account', entityId: a.id,
      before: { verified: false }, after: { verified: true }, ip: actor.ip,
    });
    return { accountId: a.id };
  });
}

/** lenderAccounts.record — a change is a new account; the old one is retired with a reason (DV 5.034). */
export async function retireLenderAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string }> {
  assertCan(actor, 'lenderAccounts.record');
  const inp = parseInput(retireLenderAccountInputSchema, input);
  return db.transaction(async (tx) => {
    const a = await lockAccount(tx, inp.accountId);
    if (a.retiredAt) throw new ValidationError('This account is already retired.');
    await tx.update(lenderPaymentAccounts).set({ retiredBy: actor.staffId, retiredAt: new Date(), retireReason: inp.reason, version: a.version + 1 })
      .where(eq(lenderPaymentAccounts.id, a.id));
    await completeActionItemsByDedupeKey(tx, `lenders.accountToVerify:${a.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'lender_account.retired', entityType: 'lender_payment_account', entityId: a.id,
      before: { retired: false }, after: { retired: true }, reason: inp.reason, ip: actor.ip,
    });
    return { accountId: a.id };
  });
}

/** A lender's accounts as shown (masked), live ones first. */
export async function listLenderAccounts(db: DbOrTx, actor: Actor, lenderId: string): Promise<LenderAccountView[]> {
  if (!can(actor, 'lenderAccounts.record') && !can(actor, 'lenderAccounts.verify')) assertCan(actor, 'takeover.view');
  const rows = await db.select().from(lenderPaymentAccounts).where(eq(lenderPaymentAccounts.lenderId, lenderId))
    .orderBy(asc(lenderPaymentAccounts.createdAt));
  return rows
    .map((a) => ({
      id: a.id, lenderId: a.lenderId, kind: a.kind, holderName: a.holderName, masked: maskLenderAccount(a), bankName: a.bankName, ifsc: a.ifsc,
      verified: a.verifiedBy !== null, retired: a.retiredAt !== null, recordedBy: a.recordedBy, verifiedBy: a.verifiedBy,
    }))
    .sort((x, y) => Number(x.retired) - Number(y.retired));
}

/** The verified, live accounts of a lender (track B offers only these for a lender payout). */
export async function liveVerifiedLenderAccounts(db: DbOrTx, lenderId: string) {
  return db.select().from(lenderPaymentAccounts)
    .where(and(eq(lenderPaymentAccounts.lenderId, lenderId), isNull(lenderPaymentAccounts.retiredAt)))
    .then((r) => r.filter((a) => a.verifiedBy !== null));
}
