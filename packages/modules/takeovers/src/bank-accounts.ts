// Stage 5 · B — MMGC bank accounts marked unavailable (PO v6 stage5 Q1): an Accounts person marks an account frozen or
// unusable with a reason (and clears it the same way); payouts never offer it and the DB refuses it. Switching = cancel
// the prepared payout with a reason and prepare it again from another account.
import { asc, eq, inArray, ledgerAccounts, type DbOrTx } from '@mmgc/db';
import { setBankAccountUnavailableInputSchema } from '@mmgc/domain';
import { NotFoundError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, parseInput, recordAudit, ForbiddenError, type Actor } from '@mmgc/platform';

/** bankAccounts.setUnavailable — reason required when marking; audited; item ledger.bankAccountUnavailable to Accounts. */
export async function setBankAccountUnavailable(db: DbOrTx, actor: Actor, input: unknown): Promise<{ accountId: string; unavailable: boolean }> {
  assertCan(actor, 'bankAccounts.setUnavailable');
  const v = parseInput(setBankAccountUnavailableInputSchema, input);
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, v.accountId)).for('update');
    if (!a || (a.kind !== 'BANK' && a.kind !== 'CASH')) throw new NotFoundError('This account was not found.');
    if (a.unavailable === v.unavailable) return { accountId: a.id, unavailable: a.unavailable };
    await tx.update(ledgerAccounts).set(v.unavailable
      ? { unavailable: true, unavailableReason: v.reason, unavailableBy: actor.staffId, unavailableAt: new Date() }
      : { unavailable: false, unavailableReason: null, unavailableBy: null, unavailableAt: null }).where(eq(ledgerAccounts.id, a.id));
    const key = `ledger.bankAccountUnavailable:${a.id}`;
    if (v.unavailable) {
      await createActionItem(tx, {
        kind: 'ledger.bankAccountUnavailable', assigneeRole: 'ACCOUNTS', entityType: 'ledger_account', entityId: a.id, href: '/accounts/bank-accounts',
        params: { account: a.name, reason: v.reason ?? '' }, dedupeKey: key,
      });
    } else {
      await completeActionItemsByDedupeKey(tx, key, actor.staffId);
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: v.unavailable ? 'ledger.account_unavailable' : 'ledger.account_available', entityType: 'ledger_account', entityId: a.id,
      before: { unavailable: a.unavailable }, after: { unavailable: v.unavailable }, reason: v.reason, ip: actor.ip,
    });
    return { accountId: a.id, unavailable: v.unavailable };
  });
}

/** bankAccounts.setUnavailable / takeover.pay.prepare. */
export async function listBankAccounts(db: DbOrTx, actor: Actor): Promise<{ id: string; code: string; name: string; last4: string | null; unavailable: boolean; unavailableReason: string | null }[]> {
  if (!can(actor, 'bankAccounts.setUnavailable') && !can(actor, 'takeover.pay.prepare')) throw new ForbiddenError();
  return db.select({ id: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, last4: ledgerAccounts.bankAccountLast4, unavailable: ledgerAccounts.unavailable,
    unavailableReason: ledgerAccounts.unavailableReason })
    .from(ledgerAccounts).where(inArray(ledgerAccounts.kind, ['BANK'])).orderBy(asc(ledgerAccounts.name)).then((r) => r.filter((x) => x));
}
