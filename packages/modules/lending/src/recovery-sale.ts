// Stage 6 · E2 — the money of a recovery sale, inside the caller's transaction (collection's recordRecoverySale):
//  1. the loan locked; what it owes on the sale date — the closing amount (closing rules) when the price covers it, else
//     the ordinary dues (the loan stays open owing the shortfall);
//  2. interest / penal recognised up to those dues (the difference, as every settlement does);
//  3. the RECOVERY_SALE posting (proceeds in; the loan's buckets out per recovery.proceedsOrder; a surplus to the
//     customer payable);
//  4. the caller records its recovery_sales row (`recordSale`, given the posting) — the DB wants it before the event;
//  5. the loan's ADJUSTMENT_IN (reason RECOVERY_SALE); a surplus held as the customer's credit (refunded like any credit);
//  6. covered: the loan closes (CLOSURE reason RECOVERY_SALE) and its books must be exactly 0.
import { customerCreditEntries, customerEvents, loanEvents, type Tx } from '@mmgc/db';
import {
  adjustmentInPayloadSchema, applyProceeds, eventColumnsFor, formatINR, todayIST, type Buckets, type ProceedsOrder,
} from '@mmgc/domain';
import { ensureCustomerPayableAccount, ensureServicingAccounts, ensureStockGoldAccount, post, postRecoverySale } from '@mmgc/ledger';
import { ValidationError, createActionItem, toAuditJson, type Actor } from '@mmgc/platform';
import { assertBooksClear, closeLoanInTx } from './closing';
import { lockCustomerCredit } from './payments';
import { assertServiceable, goldDues, goldEngineState, nextEventSeq, recogniseInterestInTx, servicingLoan } from './servicing-state';

export interface RecoverySaleSettlement {
  split: Buckets;
  surplusPaise: bigint;
  shortfallPaise: bigint;
  ledgerTransactionId: string;
  adjustmentEventId: string;
  closed: boolean;
}

export async function settleRecoverySaleInTx(
  tx: Tx, actor: Actor,
  input: {
    saleId: string; caseRef: string; loanId: string; pricePaise: bigint; order: ProceedsOrder; proceedsAccountCode: string | 'OWN_STOCK'; businessDate: string;
    recordSale: (figures: { split: Buckets; surplusPaise: bigint; shortfallPaise: bigint; ledgerTransactionId: string }) => Promise<void>;
  },
): Promise<RecoverySaleSettlement> {
  if (input.businessDate !== todayIST()) throw new ValidationError('A recovery sale is recorded on the day it is made.');
  const l = await servicingLoan(tx, input.loanId, { lock: true });
  assertServiceable(l);
  if (l.type !== 'GOLD') throw new ValidationError('Only a gold loan\'s gold is sold in recovery.');
  const state = await goldEngineState(tx, l);
  const settle = goldDues(state, input.businessDate, 'SETTLEMENT');
  const closing: Buckets = { interestPaise: settle.interestDuePaise, penalPaise: settle.penalDuePaise, principalPaise: settle.principalPaise };
  const covered = input.pricePaise >= closing.interestPaise + closing.penalPaise + closing.principalPaise;
  let owed = closing;
  if (!covered) {
    const d = goldDues(state, input.businessDate, 'ORDINARY');
    owed = { interestPaise: d.interestDuePaise, penalPaise: d.penalDuePaise, principalPaise: d.principalPaise };
    if (input.pricePaise >= owed.interestPaise + owed.penalPaise + owed.principalPaise) {
      throw new ValidationError(`The price covers the dues but not the amount to close the loan (${formatINR(closing.interestPaise + closing.penalPaise + closing.principalPaise)}, closing rules). An MD decides this sale.`);
    }
  }
  const r = applyProceeds(input.pricePaise, owed, input.order);

  await recogniseInterestInTx(tx, actor, l, { interestPaise: owed.interestPaise, penalPaise: owed.penalPaise }, input.businessDate, { type: 'recovery_sale', id: input.saleId });
  await ensureServicingAccounts(tx, { concernId: l.concernId, concernCode: l.concernCode, loanType: 'GOLD' });
  if (r.surplusPaise > 0n) await ensureCustomerPayableAccount(tx, { concernId: l.concernId, concernCode: l.concernCode });
  const proceedsAccountCode = input.proceedsAccountCode === 'OWN_STOCK' ? (await ensureStockGoldAccount(tx, l.branchId)).code : input.proceedsAccountCode;
  const posted = await post(tx, actor, postRecoverySale({
    saleId: input.saleId, caseRef: input.caseRef, loanId: l.id, subHead: l.subHead, concernId: l.concernId, concernCode: l.concernCode, branchId: l.branchId,
    businessDate: input.businessDate, pricePaise: input.pricePaise, proceedsAccountCode, ...r.split, surplusPaise: r.surplusPaise,
  }));
  await input.recordSale({ ...r, ledgerTransactionId: posted.transactionId });

  const payload = adjustmentInPayloadSchema.parse({
    reason: 'RECOVERY_SALE', requestId: input.saleId, recoverySaleId: input.saleId, creditEntryId: null, correctionInterest: null,
    split: { interestPaise: r.split.interestPaise.toString(), penalPaise: r.split.penalPaise.toString(), principalPaise: r.split.principalPaise.toString() },
  });
  const cols = eventColumnsFor('ADJUSTMENT_IN', payload);
  const [ev] = await tx.insert(loanEvents).values({
    loanId: l.id, seq: await nextEventSeq(tx, l.id), kind: 'ADJUSTMENT_IN', eventDate: input.businessDate, principalPaise: cols.principalPaise,
    interestPaise: cols.interestPaise, payload, createdBy: actor.staffId,
  }).returning({ id: loanEvents.id });

  if (r.surplusPaise > 0n) {
    await lockCustomerCredit(tx, l.customerId, l.concernId);
    await tx.insert(customerCreditEntries).values({
      customerId: l.customerId, concernId: l.concernId, deltaPaise: r.surplusPaise, source: 'RECOVERY_SURPLUS', sourceId: input.saleId, loanId: l.id,
      ledgerTransactionId: posted.transactionId, note: `Surplus of recovery sale ${input.caseRef}`, createdBy: actor.staffId,
    });
    await tx.insert(customerEvents).values({
      customerId: l.customerId, kind: 'CREDIT_HELD', actorStaffId: actor.staffId, entityType: 'recovery_sale', entityId: input.saleId,
      summary: toAuditJson({ subHead: l.subHead, amountPaise: r.surplusPaise, from: 'RECOVERY_SALE' }) as Record<string, unknown>,
    });
    await createActionItem(tx, {
      kind: 'payments.creditHeld', assigneeRole: 'ACCOUNTS', branchId: l.branchId, entityType: 'customer', entityId: l.customerId,
      href: `/customers/${l.customerCid}?tab=money`, params: { customer: l.customerName, amount: formatINR(r.surplusPaise), concern: l.concernCode },
      dedupeKey: `payments.creditHeld:${input.saleId}`,
    });
  }

  let closed = false;
  if (covered) {
    await closeLoanInTx(tx, actor, {
      loanId: l.id, asOf: input.businessDate, reason: 'RECOVERY_SALE', closingRules: 'APPLY', adjustmentEventIds: [ev!.id], paymentIds: [], requestId: null,
    });
    await assertBooksClear(tx, { id: l.id, subHead: l.subHead, concernCode: l.concernCode, type: l.type });
    closed = true;
  }
  return { ...r, ledgerTransactionId: posted.transactionId, adjustmentEventId: ev!.id, closed };
}
