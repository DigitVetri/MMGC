// Stage 5 · D — what the takeover page's funding section shows (read only).
import { fundingExcess, fundingExcessRefund } from './funding-repayments';
import {
  and, custodyHandovers, documents, eq, goldLots, ledgerAccounts, lenders, sql, takeoverFundingRepayments, takeoverFundings, takeovers, type DbOrTx,
} from '@mmgc/db';
import { NotFoundError, assertCan, getSetting, type Actor } from '@mmgc/platform';
import { staffWithRoles } from './c-views';

export interface FundingState {
  enabled: boolean; status: string; branchId: string; customerId: string; moneyAtRiskPaise: bigint | null;
  funding: null | {
    id: string; lender: string; expectedPaise: bigint; expectedOn: string; status: string; lateLevel: number; chargePaise: bigint; gstPaise: bigint;
    commitmentFiled: boolean; repaidPaise: bigint; handedOver: boolean; pendingHandoverRef: string | null;
    repayments: { id: string; amountPaise: bigint; mode: string; utr: string; businessDate: string; isFinal: boolean }[];
    /** Paid above what was owed (the customer's credit) and its refund request, if asked. */
    excessPaise: bigint; excessRefund: { id: string; ref: string; status: string } | null;
  };
  newLenders: { id: string; name: string }[]; bankAccounts: { id: string; name: string }[]; documents: { id: string; name: string; type: string }[];
  receivers: { id: string; name: string }[]; actorHoldsLot: boolean;
}

export async function fundingState(db: DbOrTx, actor: Actor, takeoverId: string): Promise<FundingState> {
  assertCan(actor, 'takeover.view');
  const [t] = await db.select().from(takeovers).where(eq(takeovers.id, takeoverId));
  if (!t) throw new NotFoundError('This takeover was not found.');
  const enabled = (await getSetting(db, 'takeoverFunding.enabled').catch(() => null)) === true;
  const [m] = (await db.execute(sql`SELECT amount_paise, status FROM money_at_risk WHERE takeover_id = ${t.id}`)).rows as { amount_paise: string; status: string }[];
  const [f] = await db.select({ f: takeoverFundings, lender: lenders.name }).from(takeoverFundings).innerJoin(lenders, eq(lenders.id, takeoverFundings.newLenderId))
    .where(eq(takeoverFundings.takeoverId, t.id));
  const reps = f ? await db.select().from(takeoverFundingRepayments).where(eq(takeoverFundingRepayments.fundingId, f.f.id)).orderBy(takeoverFundingRepayments.createdAt) : [];
  const [pending] = t.goldLotId ? await db.select({ ref: custodyHandovers.ref }).from(custodyHandovers)
    .where(and(eq(custodyHandovers.lotId, t.goldLotId), eq(custodyHandovers.purpose, 'TAKEOVER_FUNDING_DELIVERY'), eq(custodyHandovers.status, 'PENDING_RECEIPT'))) : [];
  const [lot] = t.goldLotId ? await db.select({ holder: goldLots.holderStaffId }).from(goldLots).where(eq(goldLots.id, t.goldLotId)) : [];
  const snap = (f?.f.chargeSnapshot ?? {}) as { chargePaise?: string; gstPaise?: string };
  return {
    enabled, status: t.status, branchId: t.branchId, customerId: t.customerId, moneyAtRiskPaise: m?.status === 'OPEN' ? BigInt(m.amount_paise) : null,
    funding: f ? {
      id: f.f.id, lender: f.lender, expectedPaise: f.f.expectedPaise, expectedOn: f.f.expectedOn, status: f.f.status, lateLevel: f.f.lateLevel,
      chargePaise: BigInt(snap.chargePaise ?? '0'), gstPaise: BigInt(snap.gstPaise ?? '0'), commitmentFiled: f.f.commitmentDocumentId !== null,
      repaidPaise: reps.reduce((s, r) => s + r.amountPaise, 0n), handedOver: f.f.handoverId !== null, pendingHandoverRef: pending?.ref ?? null,
      repayments: reps.map((r) => ({ id: r.id, amountPaise: r.amountPaise, mode: r.mode, utr: r.utr, businessDate: r.businessDate, isFinal: r.isFinal })),
      excessPaise: await fundingExcess(db, f.f.id), excessRefund: await fundingExcessRefund(db, t.customerId, t.ref),
    } : null,
    newLenders: !f && enabled ? (await db.select({ id: lenders.id, name: lenders.name }).from(lenders).where(and(eq(lenders.isNewLender, true), eq(lenders.status, 'ACTIVE')))) : [],
    bankAccounts: f ? await db.select({ id: ledgerAccounts.id, name: ledgerAccounts.name }).from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.kind, 'BANK'), eq(ledgerAccounts.active, true), eq(ledgerAccounts.unavailable, false))) : [],
    documents: f ? (await db.select({ id: documents.id, type: documents.type, at: documents.uploadedAt }).from(documents)
      .where(eq(documents.customerId, t.customerId)).orderBy(documents.uploadedAt)).map((d) => ({ id: d.id, type: d.type, name: `${d.type} · ${d.at.toISOString().slice(0, 10)}` })) : [],
    receivers: f && !f.f.handoverId ? (await staffWithRoles(db, ['OH', 'OPERATIONS', 'LOCKER'])).filter((s) => s.id !== actor.staffId) : [],
    actorHoldsLot: lot?.holder === actor.staffId,
  };
}
