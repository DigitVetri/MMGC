// Test support for track C (not exported from the package index). Track A's postPaymentInTx is a stub on this branch, so
// C's tests replace it (vi.mock('./payments')) with this stand-in that writes what A's real one must: the receipt row,
// its PAYMENT event (the split the caller confirmed), interest recognised first as the DIFFERENCE between the split and
// what the receivable holds (3a M-7 — so the receivable is cleared by the payment), and the PAYMENT posting (DR the
// branch cash / CR principal, interest receivable, penal receivable). Only what the DB guards accept; no excess.
import { randomUUID } from 'node:crypto';
import { concerns, customers, eq, loanEvents, loans, max, payments, type Tx } from '@mmgc/db';
import { accountCode, todayIST, type LedgerEntryDraft } from '@mmgc/domain';
import { ensureBranchCashAccount, ensureServicingAccounts, post } from '@mmgc/ledger';
import type { Actor } from '@mmgc/platform';
import { loanSubledger } from '../servicing-loan';
import type { PostedPayment, PostPaymentInput } from '../types-3b';

export const fakePayments: PostPaymentInput[] = [];

export async function fakePostPaymentInTx(tx: Tx, actor: Actor, raw: unknown): Promise<PostedPayment> {
  const input = raw as PostPaymentInput;
  fakePayments.push(input);
  const [l] = await tx.select({ id: loans.id, subHead: loans.subHead, concernId: loans.concernId, customerId: loans.customerId, type: loans.type })
    .from(loans).where(eq(loans.id, input.loanId)).for('update');
  const [c] = await tx.select({ code: concerns.code }).from(concerns).where(eq(concerns.id, l!.concernId));
  const [cust] = await tx.select({ branchId: customers.branchId }).from(customers).where(eq(customers.id, l!.customerId));
  const date = input.businessDate ?? todayIST();
  const split = { interest: BigInt(input.expectedSplit.interestPaise), penal: BigInt(input.expectedSplit.penalPaise), principal: BigInt(input.expectedSplit.principalPaise) };
  const amount = BigInt(input.amountPaise);
  const paymentId = randomUUID();
  await ensureServicingAccounts(tx, { concernId: l!.concernId, concernCode: c!.code, loanType: l!.type });
  const cash = await ensureBranchCashAccount(tx, cust!.branchId);
  const ctx = { branchId: cust!.branchId, concernId: l!.concernId, loanId: l!.id, businessDate: date, source: { type: 'payment', id: paymentId } };

  // Interest recognised first: the difference (split − receivable so far), either direction.
  const sub = await loanSubledger(tx, { id: l!.id, concernCode: c!.code, type: l!.type });
  const diff = split.interest - sub.interestReceivablePaise;
  let recognitionTransactionId: string | null = null;
  if (diff !== 0n) {
    const amt = diff > 0n ? diff : -diff;
    const rec: LedgerEntryDraft = { accountCode: accountCode.interestReceivable(c!.code, l!.type), side: diff > 0n ? 'DR' : 'CR', amountPaise: amt, loanId: l!.id };
    const inc: LedgerEntryDraft = { accountCode: accountCode.interestIncome(c!.code, l!.type), side: diff > 0n ? 'CR' : 'DR', amountPaise: amt, loanId: l!.id };
    recognitionTransactionId = (await post(tx, actor, { ...ctx, kind: 'INTEREST_CHARGE', narration: `Interest recognised (${l!.subHead})`, entries: [rec, inc] })).transactionId;
  }
  const penalDiff = split.penal - sub.penalReceivablePaise;
  if (penalDiff !== 0n) {
    const amt = penalDiff > 0n ? penalDiff : -penalDiff;
    await post(tx, actor, {
      ...ctx, kind: 'PENAL_CHARGE', narration: `Penal recognised (${l!.subHead})`, entries: [
        { accountCode: accountCode.penalReceivable(c!.code, l!.type), side: penalDiff > 0n ? 'DR' : 'CR', amountPaise: amt, loanId: l!.id },
        { accountCode: accountCode.penalIncome(c!.code, l!.type), side: penalDiff > 0n ? 'CR' : 'DR', amountPaise: amt, loanId: l!.id },
      ],
    });
  }
  const credits: LedgerEntryDraft[] = [
    ...(split.principal > 0n ? [{ accountCode: accountCode.loanPrincipal(c!.code, l!.type), side: 'CR' as const, amountPaise: split.principal, loanId: l!.id }] : []),
    ...(split.interest > 0n ? [{ accountCode: accountCode.interestReceivable(c!.code, l!.type), side: 'CR' as const, amountPaise: split.interest, loanId: l!.id }] : []),
    ...(split.penal > 0n ? [{ accountCode: accountCode.penalReceivable(c!.code, l!.type), side: 'CR' as const, amountPaise: split.penal, loanId: l!.id }] : []),
  ];
  const posted = await post(tx, actor, {
    ...ctx, kind: 'PAYMENT', narration: `Payment on ${l!.subHead}`,
    entries: [{ accountCode: cash.code, side: 'DR', amountPaise: amount, loanId: l!.id }, ...credits],
  });
  const [{ last } = { last: 0 }] = await tx.select({ last: max(loanEvents.seq) }).from(loanEvents).where(eq(loanEvents.loanId, l!.id))
    .then((r) => r.map((x) => ({ last: x.last ?? 0 })));
  const [ev] = await tx.insert(loanEvents).values({
    loanId: l!.id, seq: last + 1, kind: 'PAYMENT', eventDate: date, principalPaise: split.principal, interestPaise: split.interest, createdBy: actor.staffId,
    payload: {
      paymentId, mode: input.mode, amountPaise: amount.toString(),
      split: { interestPaise: split.interest.toString(), penalPaise: split.penal.toString(), principalPaise: split.principal.toString() },
      excessPaise: '0', excessHandling: 'NONE',
    },
  }).returning({ id: loanEvents.id });
  const receiptNo = `${c!.code}-R${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
  await tx.insert(payments).values({
    id: paymentId, receiptNo, concernId: l!.concernId, loanId: l!.id, customerId: l!.customerId, branchId: cust!.branchId, businessDate: date,
    mode: input.mode, reference: input.mode === 'CASH' ? null : (input.reference ?? `UTR${randomUUID().slice(0, 12)}`), amountPaise: amount,
    interestPaise: split.interest, penalPaise: split.penal, principalPaise: split.principal, feesPaise: 0n, excessPaise: 0n, excessHandling: null,
    receivedBy: actor.staffId, loanEventId: ev!.id, ledgerTransactionId: posted.transactionId, recognitionTransactionId,
  });
  return {
    paymentId, receiptNo, loanEventId: ev!.id, ledgerTransactionId: posted.transactionId,
    recognitionTransactionIds: recognitionTransactionId ? [recognitionTransactionId] : [], creditPaise: 0n, refundRequestId: null, documentJobId: randomUUID(),
  };
}
