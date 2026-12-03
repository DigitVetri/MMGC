// Stage 7 · A — an IPM member's bank account (where pledge money comes in; DV 7.032). Added by the Banker with a proof,
// verified by Accounts or an MD (≠ who added it); verification opens the member's IPM ledger account. The number is
// encrypted; only the last 4 are shown. A change is a new account and the old one retired with a reason.
import { eq, ipmMemberAccounts, ipmMembers, type DbOrTx } from '@mmgc/db';
import { ensureAccount } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem,
  encryptSecret, keyedHash, normaliseLookupValue, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { IPM_FILE_KEY } from './ipm-members';

const uuid = z.uuid();
const addSchema = z.object({
  memberId: uuid,
  holderName: z.string().trim().min(1).max(120),
  accountNumber: z.string().trim().regex(/^[0-9 ]{6,24}$/, 'Digits only'),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'An IFSC looks like SBIN0001234'),
  bankName: z.string().trim().min(2).max(80),
  proofFileKey: z.string().regex(IPM_FILE_KEY, 'Upload the proof again'),
}).strict();
const accountIdSchema = z.object({ accountId: uuid }).strict();
const retireSchema = z.object({ accountId: uuid, reason: z.string().trim().min(3, 'Write a few words').max(500) }).strict();

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505' || (e as { cause?: { code?: string } } | null)?.cause?.code === '23505';

/** ipm.manage — records a member's bank account, unverified; Accounts is asked to verify it. */
export async function addIpmMemberAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string }> {
  assertCan(actor, 'ipm.manage');
  const inp = parseInput(addSchema, input);
  if (IPM_FILE_KEY.exec(inp.proofFileKey)?.[1] !== inp.memberId) throw new ValidationError('Upload the proof again (the file does not belong to this member).');
  const value = normaliseLookupValue('BANK_ACCOUNT', inp.accountNumber);
  try {
    return await db.transaction(async (tx) => {
      const [m] = await tx.select().from(ipmMembers).where(eq(ipmMembers.id, inp.memberId));
      if (!m || !can(actor, 'ipm.manage', { branchId: m.branchId })) throw new NotFoundError('This IPM member was not found.');
      if (m.status === 'STOPPED') throw new ValidationError('This member is stopped; no account is added.');
      const last4 = value.slice(-4);
      const [a] = await tx.insert(ipmMemberAccounts).values({
        memberId: m.id, holderName: inp.holderName, ciphertext: encryptSecret(value, `ipm-account:${m.id}`), lookupHash: keyedHash('IPM_BANK', value),
        last4, ifsc: inp.ifsc, bankName: inp.bankName, proofFileKey: inp.proofFileKey, addedBy: actor.staffId,
      }).returning({ id: ipmMemberAccounts.id });
      await createActionItem(tx, {
        kind: 'funding.ipmAccountToVerify', assigneeRole: 'ACCOUNTS', branchId: m.branchId, entityType: 'ipm_member_account', entityId: a!.id,
        href: `/funding/ipm-members/${m.id}`, params: { ref: m.ref, name: m.fullName }, dedupeKey: `ipm.accountToVerify:${a!.id}`,
      });
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'ipm_account.added', entityType: 'ipm_member_account', entityId: a!.id,
        after: { memberId: m.id, last4, ifsc: inp.ifsc }, ip: actor.ip,
      });
      return { accountId: a!.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('This account is already recorded.');
    throw e;
  }
}

async function lockAccount(tx: DbOrTx, actor: Actor, accountId: string, permission: 'ipm.manage' | 'ipm.account.verify') {
  const [a] = await tx.select().from(ipmMemberAccounts).where(eq(ipmMemberAccounts.id, accountId)).for('update');
  if (!a) throw new NotFoundError('This account was not found.');
  const [m] = await tx.select().from(ipmMembers).where(eq(ipmMembers.id, a.memberId));
  if (!m || !can(actor, permission, { branchId: m.branchId })) throw new NotFoundError('This account was not found.');
  return { a, m };
}

/** ipm.account.verify — Accounts or an MD (≠ who added it) verifies; the member's IPM ledger account is opened. */
export async function verifyIpmMemberAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string; ledgerAccountId: string }> {
  assertCan(actor, 'ipm.account.verify');
  const inp = parseInput(accountIdSchema, input);
  return db.transaction(async (tx) => {
    const { a, m } = await lockAccount(tx, actor, inp.accountId, 'ipm.account.verify');
    if (a.retiredAt) throw new ValidationError('This account was retired; it cannot be verified.');
    if (a.verifiedBy) throw new ConflictError('This account is already verified.');
    assertDifferentPeople(a.addedBy, actor.staffId, 'add and verify the same account');
    const ledger = await ensureAccount(tx, {
      code: `IPM:${m.ref}:${a.last4}:${a.id.slice(0, 8)}`, name: `${m.fullName} (${m.ref}) · ${a.bankName} •••• ${a.last4}`, type: 'ASSET', kind: 'IPM',
      branchId: m.branchId, bankName: a.bankName, bankAccountLast4: a.last4,
    });
    await tx.update(ipmMemberAccounts).set({ verifiedBy: actor.staffId, verifiedAt: new Date(), ledgerAccountId: ledger.id, version: a.version + 1 })
      .where(eq(ipmMemberAccounts.id, a.id));
    await completeActionItemsByDedupeKey(tx, `ipm.accountToVerify:${a.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ipm_account.verified', entityType: 'ipm_member_account', entityId: a.id,
      before: { verified: false }, after: { verified: true, ledgerAccountId: ledger.id }, ip: actor.ip,
    });
    return { accountId: a.id, ledgerAccountId: ledger.id };
  });
}

/** ipm.manage — retires an account (a change of account is a new one plus this). */
export async function retireIpmMemberAccount(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string }> {
  assertCan(actor, 'ipm.manage');
  const inp = parseInput(retireSchema, input);
  return db.transaction(async (tx) => {
    const { a } = await lockAccount(tx, actor, inp.accountId, 'ipm.manage');
    if (a.retiredAt) throw new ConflictError('This account is already retired.');
    await tx.update(ipmMemberAccounts).set({ retiredBy: actor.staffId, retiredAt: new Date(), retireReason: inp.reason, version: a.version + 1 })
      .where(eq(ipmMemberAccounts.id, a.id));
    await completeActionItemsByDedupeKey(tx, `ipm.accountToVerify:${a.id}`, actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'ipm_account.retired', entityType: 'ipm_member_account', entityId: a.id,
      before: { retired: false }, after: { retired: true }, reason: inp.reason, ip: actor.ip,
    });
    return { accountId: a.id };
  });
}
