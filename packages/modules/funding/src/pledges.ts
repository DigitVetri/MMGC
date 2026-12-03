// Stage 7 · B — pledges (PDF §7.6, spec §2.3–§2.5). The Banker proposes whole lots of one branch with an IPM member and an
// institution branch (rate card in force; member limits; consent and cap rules from REQUIRED settings) → a PLEDGE request
// (subject PLEDGE) → APPROVED → the gold goes out by Stage 4 hand-overs (PLEDGE_DELIVERY; on arrival the lot is
// PLEDGED_OUT through a PLEDGE_OUT lot change) → the institution's receipt, recorded by the Banker and confirmed by
// Accounts (≠) → the money in, confirmed by Accounts from the bank statement (ledger PLEDGE_RECEIPT) → ACTIVE; interest
// accrues daily (pledgeInterestOwed, ledger PLEDGE_INTEREST). Release: a PLEDGE_RELEASE request (or a customer's closing)
// → payment recorded by one person and confirmed by another (ledger PLEDGE_RELEASE) → PLEDGE_COLLECTION hand-overs (on
// arrival PLEDGE_RETURN puts the lot back to its status before) → RELEASED when every lot is back.
import { randomUUID } from 'node:crypto';
import {
  actionItems, and, asc, counters, customers, desc, documents, eq, goldLotChanges, goldLots, gte, holidays, inArray, institutionBranches, institutions, ipmMemberAccounts,
  ipmMembers, isNotNull, isNull, ledgerAccounts, loans, lte, pledgeChanges, pledgeComplaints, pledgeEvents, pledgeInterestPayments, pledgeLots, pledgeNotices, pledgeRenewals, pledges, requests, sql, staff,
  custodyHandovers, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  MARGIN_CALL_OPTIONS, PLEDGE_APPROVAL_LAPSE_DAYS, PLEDGE_DUE_PLANS, addDays, geoSchema, marginCallDeadline, pledgeAmountGap, pledgeDueStage, pledgeInterestOwed,
  pledgeRateOf, pledgeRefOf, pledgeWorkingDueDate, type PledgeInterestMethod, type PledgeStatus, type RateCardTerms,
} from '@mmgc/domain';
import { registerPledgeCustodyRecorder, registerReleaseGate, startHandover, weighingTolerance, type ReleaseAuthorisation } from '@mmgc/custody';
import { ensureAccount, post } from '@mmgc/ledger';
import { loanDues, registerPledgedLotClosingHook } from '@mmgc/lending';
import {
  ConflictError, NotFoundError, SettingNotSetError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem,
  getRequiredSetting, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import { closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import { z } from 'zod';
import { rateCardInForce } from './institutions';

export const PLEDGE_FILE_KEY = /^pledges\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;
const OPEN_STATUSES = ['DRAFT', 'APPROVED', 'DELIVERING', 'ACTIVE', 'RELEASING'] as const;
const uuid = z.uuid();
const paise = z.string().trim().regex(/^\d{1,15}$/, 'Whole paise');
const positivePaise = paise.refine((v) => BigInt(v) > 0n, 'More than ₹0');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');
const reason = z.string().trim().min(3, 'Write a few words').max(500);
const mg = z.number().int().min(1).max(100_000_000);

export const istToday = (now = new Date()): string => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === '23505' || (e as { cause?: { code?: string } } | null)?.cause?.code === '23505';

type PledgeRow = typeof pledges.$inferSelect;

export async function nextPledgeRef(tx: DbOrTx): Promise<string> {
  await tx.insert(counters).values({ name: 'pledge.ref', nextValue: 1 }).onConflictDoNothing();
  const [r] = await tx.update(counters).set({ nextValue: sql`${counters.nextValue} + 1` }).where(eq(counters.name, 'pledge.ref'))
    .returning({ issued: sql<number>`${counters.nextValue} - 1` });
  return pledgeRefOf(Number(r!.issued));
}

async function lockPledge(tx: DbOrTx, actor: Actor, pledgeId: string, permission: Parameters<typeof can>[1]): Promise<PledgeRow> {
  if (!uuid.safeParse(pledgeId).success) throw new NotFoundError('This pledge was not found.');
  const [p] = await tx.select().from(pledges).where(eq(pledges.id, pledgeId)).for('update');
  if (!p || !can(actor, permission, { branchId: p.branchId })) throw new NotFoundError('This pledge was not found.');
  return p;
}

const item = (pledge: { id: string; ref: string; branchId: string }, kind: string, role: 'BANKER' | 'ACCOUNTS' | 'MD' | 'OH', extra: Record<string, unknown> = {}) => ({
  kind, assigneeRole: role, branchId: pledge.branchId, entityType: 'pledge', entityId: pledge.id, href: `/funding/pledges/${pledge.id}`,
  params: { ref: pledge.ref, ...extra }, dedupeKey: `${kind}:${pledge.id}`,
});

async function event(tx: DbOrTx, actor: Actor | null, pledgeId: string, kind: (typeof pledgeEvents.$inferInsert)['kind'], onDate: string, o: { amountPaise?: bigint; note?: string } = {}) {
  await tx.insert(pledgeEvents).values({ pledgeId, kind, onDate, amountPaise: o.amountPaise ?? null, recordedBy: actor?.staffId ?? null, note: o.note ?? null });
}

/** The amount open on a member's pledges (proposed through releasing), in all or one institution. */
async function memberOpenPaise(tx: DbOrTx, memberId: string, institutionId?: string): Promise<bigint> {
  const [r] = await tx.select({ s: sql<string>`coalesce(sum(coalesce(${pledges.receivedPaise}, ${pledges.amountPaise})), 0)` }).from(pledges)
    .innerJoin(institutionBranches, eq(institutionBranches.id, pledges.institutionBranchId))
    .where(and(eq(pledges.memberId, memberId), inArray(pledges.status, [...OPEN_STATUSES]), institutionId ? eq(institutionBranches.institutionId, institutionId) : undefined));
  return BigInt(r?.s ?? '0');
}

/** What a member may still borrow: within their total limit, and at this institution. */
export async function memberHeadroom(db: DbOrTx, memberId: string, institutionId: string | null): Promise<{ totalPaise: bigint; institutionPaise: bigint | null }> {
  const [m] = await db.select().from(ipmMembers).where(eq(ipmMembers.id, memberId));
  if (!m || m.status !== 'ACTIVE' || m.outstandingCapPaise === null) return { totalPaise: 0n, institutionPaise: institutionId ? 0n : null };
  const total = m.outstandingCapPaise - await memberOpenPaise(db, memberId);
  const inst = institutionId ? (m.perInstitutionCapPaise ?? 0n) - await memberOpenPaise(db, memberId, institutionId) : null;
  return { totalPaise: total, institutionPaise: inst };
}

// ---------------------------------------------------------------------------------------------------------------- propose

const proposeSchema = z.object({
  memberId: uuid,
  institutionBranchId: uuid,
  lotIds: z.array(uuid).min(1, 'Choose the gold to pledge').max(200),
  amountPaise: positivePaise,
  tenureDays: z.number().int().min(1).max(3650),
  /** null = the rate card's rate. */
  rateBpsPerYear: z.number().int().min(1).max(10_000).nullable().default(null),
  rateReason: z.string().trim().max(500).nullable().default(null),
}).strict();

interface LotPick { lotId: string; lotNo: string; loanId: string | null; customerId: string | null; status: string; grossMg: number; netMg: number }

/**
 * The checks every pledge passes (spec §2.3; refused with the reason): pledging on and this institution's kind allowed;
 * the member ACTIVE within their limits; the institution approved with a rate card in force (min / max, tenure, per-person
 * cap); whole lots of one MMGC branch, in MMGC's hands, not frozen, not already pledged, a customer's lot only with an
 * open loan and as the consent rule allows, at most the set number of customers; the amount on customers' gold within
 * the cap against what they owe.
 */
export async function assertPledgeAllowed(tx: Tx, actor: Actor, inp: z.output<typeof proposeSchema>, today: string) {
  const enabled = await getRequiredSetting(tx, 'pledging.enabled');
  if (!enabled.enabled) throw new ValidationError('Pledging is off (Settings: pledging). An MD turns it on on the advisor\'s word.');
  const limits = await getRequiredSetting(tx, 'pledging.approvalLimits');
  const [m] = await tx.select().from(ipmMembers).where(eq(ipmMembers.id, inp.memberId));
  if (!m || !can(actor, 'pledges.manage', { branchId: m.branchId })) throw new NotFoundError('This IPM member was not found.');
  if (m.status !== 'ACTIVE' || m.outstandingCapPaise === null) throw new ValidationError(`${m.fullName} (${m.ref}) is not an active IPM member.`, { memberId: 'Choose an active member' });
  const [ib] = await tx.select({ b: institutionBranches, i: institutions }).from(institutionBranches)
    .innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId)).where(eq(institutionBranches.id, inp.institutionBranchId));
  if (!ib) throw new NotFoundError('This institution branch was not found.');
  if (ib.i.status !== 'ACTIVE') throw new ValidationError(`${ib.i.name} is not approved for pledging.`, { institutionBranchId: 'Choose an approved institution' });
  if (!enabled.allowedInstitutionTypes.includes(ib.i.type)) throw new ValidationError(`Pledging with a ${ib.i.type.replace('_', ' ').toLowerCase()} is not allowed (Settings: pledging).`);
  const card = await rateCardInForce(tx, ib.b.id, today);
  if (!card) throw new ValidationError(`${ib.i.name} (${ib.b.name}) has no approved rate card in force.`, { institutionBranchId: 'Ask an MD to approve its rate card' });
  const t: RateCardTerms = card.terms;
  const amount = BigInt(inp.amountPaise);
  if (amount < BigInt(t.minPerPledgePaise)) throw new ValidationError('Below the institution\'s minimum per pledge.', { amountPaise: 'Below the minimum' });
  if (t.maxPerPledgePaise !== null && amount > BigInt(t.maxPerPledgePaise)) throw new ValidationError('Above the institution\'s maximum per pledge.', { amountPaise: 'Above the maximum' });
  if (!t.tenuresDays.includes(inp.tenureDays)) throw new ValidationError(`The institution lends for ${t.tenuresDays.join(' / ')} days.`, { tenureDays: 'Choose one of its tenures' });
  if (t.perPersonCapPaise !== null && await memberOpenPaise(tx, m.id, ib.i.id) + amount > BigInt(t.perPersonCapPaise)) {
    throw new ValidationError(`${ib.i.name} lends at most its per-person cap to ${m.fullName}.`, { amountPaise: 'Above the institution\'s per-person cap' });
  }
  if (await memberOpenPaise(tx, m.id) + amount > m.outstandingCapPaise) throw new ValidationError(`Above ${m.fullName}'s total limit.`, { amountPaise: 'Above the member\'s limit' });
  if (await memberOpenPaise(tx, m.id, ib.i.id) + amount > (m.perInstitutionCapPaise ?? 0n)) {
    throw new ValidationError(`Above ${m.fullName}'s limit with ${ib.i.name}.`, { amountPaise: 'Above the member\'s limit there' });
  }

  // The lots: whole lots, one MMGC branch, in MMGC's hands.
  const ids = [...new Set(inp.lotIds)];
  if (ids.length !== inp.lotIds.length) throw new ValidationError('A lot is listed twice.', { lotIds: 'Each lot once' });
  const lots = await tx.select().from(goldLots).where(inArray(goldLots.id, ids)).orderBy(asc(goldLots.lotNo)).for('update');
  if (lots.length !== ids.length) throw new NotFoundError('A lot was not found.');
  const branchIds = new Set(lots.map((l) => l.branchId));
  if (branchIds.size !== 1) throw new ValidationError('One pledge takes the gold of one branch.', { lotIds: 'Choose lots of one branch' });
  const branchId = lots[0]!.branchId;
  if (!can(actor, 'pledges.manage', { branchId })) throw new NotFoundError('A lot was not found.');
  const open = await tx.select({ lotId: pledgeLots.lotId }).from(pledgeLots).where(and(inArray(pledgeLots.lotId, ids), eq(pledgeLots.open, true)));
  const openLoans = await tx.select({ id: loans.id, lotId: loans.goldLotId, customerId: loans.customerId, subHead: loans.subHead }).from(loans)
    .where(and(inArray(loans.goldLotId, ids), eq(loans.status, 'OPEN')));
  const picks: LotPick[] = [];
  for (const l of lots) {
    const bad = (why: string) => new ValidationError(`Lot ${l.lotNo} ${why}.`, { lotIds: `Lot ${l.lotNo} ${why}` });
    if (l.frozen) throw bad('is frozen');
    if (!['COUNTER', 'LOCKER', 'STAFF'].includes(l.location)) throw bad('is not in MMGC\'s hands');
    if (open.some((o) => o.lotId === l.id)) throw bad('is already in a pledge');
    if (l.ownerKind === 'STOCK') {
      if (l.status === 'RELEASED' || l.status === 'PLEDGED_OUT') throw bad('cannot be pledged now');
      picks.push({ lotId: l.id, lotNo: l.lotNo, loanId: null, customerId: null, status: l.status, grossMg: l.referenceGrossMg, netMg: l.referenceNetMg });
    } else if (l.ownerKind === 'LOAN') {
      const loan = openLoans.find((x) => x.lotId === l.id);
      if (!loan || l.status !== 'UNDER_LOAN') throw bad('has no open loan');
      picks.push({ lotId: l.id, lotNo: l.lotNo, loanId: loan.id, customerId: loan.customerId, status: l.status, grossMg: l.referenceGrossMg, netMg: l.referenceNetMg });
    } else {
      throw bad('cannot be pledged (a takeover\'s gold)');
    }
  }
  const customerIds = [...new Set(picks.flatMap((p) => (p.customerId ? [p.customerId] : [])))];
  if (customerIds.length > limits.maxCustomersPerPledge) {
    throw new ValidationError(`At most ${limits.maxCustomersPerPledge} customers' gold in one pledge.`, { lotIds: 'Fewer customers' });
  }
  if (customerIds.length) {
    const consent = await getRequiredSetting(tx, 'pledging.consentRule');
    if (consent.customerLots === 'NEVER') throw new ValidationError('Customers\' gold is not pledged (Settings: pledge consent). Choose MMGC\'s own stock.', { lotIds: 'Own stock only' });
    if (consent.customerLots === 'SEPARATE_CONSENT') {
      const withConsent = await tx.selectDistinct({ c: documents.customerId }).from(documents)
        .where(and(inArray(documents.customerId, customerIds), eq(documents.category, 'PLEDGE'), eq(documents.verificationStatus, 'VERIFIED'), isNull(documents.supersededAt)));
      const missing = customerIds.filter((c) => !withConsent.some((w) => w.c === c));
      if (missing.length) {
        const names = await tx.select({ n: customers.fullName }).from(customers).where(inArray(customers.id, missing));
        throw new ValidationError(`No verified pledge consent on file for ${names.map((x) => x.n).join(', ')}.`, { lotIds: 'Consent needed' });
      }
    }
    const cap = await getRequiredSetting(tx, 'pledging.capVsCustomerDues');
    if (cap.mode !== 'NO_CAP') {
      let owed = 0n;
      for (const p of picks) if (p.loanId) owed += (await loanDues(tx, p.loanId, today)).totalOutstandingPaise;
      const totalNet = picks.reduce((s, p) => s + BigInt(p.netMg), 0n);
      const customerNet = picks.reduce((s, p) => s + (p.customerId ? BigInt(p.netMg) : 0n), 0n);
      // The part of the amount on customers' gold, by net weight (own stock carries the rest).
      const onCustomers = (amount * customerNet + totalNet - 1n) / totalNet;
      const allowed = cap.mode === 'NEVER_MORE_THAN_OWED' ? owed : (owed * BigInt(cap.percentBps)) / 10_000n;
      if (onCustomers > allowed) throw new ValidationError('More than the cap against what these customers owe (Settings: pledge cap).', { amountPaise: 'Above the cap on customers\' gold' });
    }
  }
  const rate = pledgeRateOf(t.interest.rateBpsPerYear, inp.rateBpsPerYear);
  if (rate.source === 'OVERRIDE' && (inp.rateReason ?? '').trim().length < 3) throw new ValidationError('Say why the rate differs from the rate card.', { rateReason: 'Write a few words' });
  return { member: m, ib, card, terms: t, branchId, picks, customers: customerIds.length, rate };
}

/** pledges.manage — the Banker proposes a pledge; its PLEDGE request goes for approval (pledging.approvalLimits). */
export async function proposePledge(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string; ref: string; requestId: string; requestRef: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(proposeSchema, input);
  const today = istToday();
  try {
    return await db.transaction(async (tx) => {
      const ok = await assertPledgeAllowed(tx, actor, inp, today);
      const ref = await nextPledgeRef(tx);
      const [p] = await tx.insert(pledges).values({
        ref, branchId: ok.branchId, memberId: ok.member.id, institutionBranchId: ok.ib.b.id, rateCardId: ok.card.id, amountPaise: BigInt(inp.amountPaise),
        rateBpsPerYear: ok.rate.rateBpsPerYear, rateSource: ok.rate.source, rateReason: ok.rate.source === 'OVERRIDE' ? inp.rateReason!.trim() : null,
        interestMethod: ok.terms.interest.method, minimumDays: ok.terms.interest.minimumDays, tenureDays: inp.tenureDays, proposedBy: actor.staffId,
      }).returning();
      await tx.insert(pledgeLots).values(ok.picks.map((x) => ({
        pledgeId: p!.id, lotId: x.lotId, loanId: x.loanId, customerId: x.customerId, statusBefore: x.status as 'UNDER_LOAN', grossMg: x.grossMg, netMg: x.netMg,
      })));
      const r = await raiseRequest(tx, actor, {
        type: 'PLEDGE', subject: { type: 'PLEDGE', id: p!.id }, amountPaise: inp.amountPaise,
        data: {
          pledgeId: p!.id, ref, memberRef: ok.member.ref, institutionName: `${ok.ib.i.name} · ${ok.ib.b.name}`, lotNos: ok.picks.map((x) => x.lotNo),
          customers: ok.customers, ownStockLots: ok.picks.filter((x) => !x.customerId).length, amountPaise: inp.amountPaise,
          rateBpsPerYear: ok.rate.rateBpsPerYear, rateSource: ok.rate.source, rateReason: ok.rate.source === 'OVERRIDE' ? inp.rateReason!.trim() : null, tenureDays: inp.tenureDays,
        },
      });
      await tx.update(pledges).set({ requestId: r.requestId }).where(eq(pledges.id, p!.id));
      await recordAudit(tx, {
        actorStaffId: actor.staffId, action: 'pledge.proposed', entityType: 'pledge', entityId: p!.id,
        after: { ref, member: ok.member.ref, institutionBranchId: ok.ib.b.id, lots: ok.picks.length, amountPaise: inp.amountPaise, rate: ok.rate, request: r.ref }, ip: actor.ip,
      });
      return { pledgeId: p!.id, ref, requestId: r.requestId, requestRef: r.ref };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError('One of these lots was just put in another pledge. Choose again.');
    throw e;
  }
}

/** pledges.manage — an approved PLEDGE request: the pledge is APPROVED and the gold may go (within 3 days, DV 7.096). */
export async function applyPledgeApproval(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ pledgeId: uuid }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (p.status !== 'DRAFT') throw new ConflictError('This pledge is already approved (or closed).');
    const [r] = await tx.select().from(requests).where(eq(requests.id, p.requestId!));
    if (!r || r.status !== 'COMPLETED' || r.withdrawnAt) throw new ValidationError('This pledge\'s request is not approved yet.');
    await tx.update(pledges).set({ status: 'APPROVED', approvedAt: new Date(), version: p.version + 1 }).where(eq(pledges.id, p.id));
    await closeToCompleteItem(tx, r.id, actor.staffId);
    await createActionItem(tx, item(p, 'funding.pledgeToDeliver', 'BANKER'));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.approved', entityType: 'pledge', entityId: p.id, before: { status: 'DRAFT' }, after: { status: 'APPROVED', request: r.ref }, ip: actor.ip });
    return { pledgeId: p.id };
  });
}

const lapsed = (p: PledgeRow, now = new Date()) => p.status === 'APPROVED' && p.approvedAt !== null && now.getTime() - p.approvedAt.getTime() > PLEDGE_APPROVAL_LAPSE_DAYS * 86_400_000;

/** pledges.manage (the Banker) or an OH / MD (ipm.stop) — cancels a pledge before any gold reaches the institution (DV 7.097). */
export async function cancelPledge(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string }> {
  const inp = parseInput(z.object({ pledgeId: uuid, reason }).strict(), input);
  const perm = can(actor, 'pledges.manage') ? 'pledges.manage' as const : 'ipm.stop' as const;
  assertCan(actor, perm);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, perm);
    if (!['DRAFT', 'APPROVED', 'DELIVERING'].includes(p.status)) throw new ConflictError('This pledge can no longer be cancelled.');
    if (p.status === 'DRAFT') {
      const [r] = await tx.select({ status: requests.status, ref: requests.ref }).from(requests).where(eq(requests.id, p.requestId!));
      if (r && (r.status === 'PENDING' || r.status === 'RETURNED')) throw new ConflictError(`Request ${r.ref} is still open: cancel or reject it on Approvals first.`);
    }
    const lots = await tx.select().from(pledgeLots).where(eq(pledgeLots.pledgeId, p.id));
    if (lots.some((l) => l.deliveredAt)) throw new ConflictError('Gold has reached the institution: release the pledge instead.');
    const [pending] = await tx.select({ ref: custodyHandovers.ref }).from(custodyHandovers)
      .where(and(inArray(custodyHandovers.lotId, lots.map((l) => l.lotId)), eq(custodyHandovers.status, 'PENDING_RECEIPT'), eq(custodyHandovers.purpose, 'PLEDGE_DELIVERY')));
    if (pending) throw new ConflictError(`Hand-over ${pending.ref} is on its way to the institution: cancel it first.`);
    await tx.update(pledges).set({ status: 'CANCELLED', cancelledBy: actor.staffId, cancelledAt: new Date(), cancelReason: inp.reason, version: p.version + 1 }).where(eq(pledges.id, p.id));
    await tx.update(pledgeLots).set({ open: false }).where(eq(pledgeLots.pledgeId, p.id));
    await event(tx, actor, p.id, 'CANCELLED', istToday(), { note: inp.reason });
    for (const k of ['funding.pledgeToDeliver']) await completeActionItemsByDedupeKey(tx, `${k}:${p.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.cancelled', entityType: 'pledge', entityId: p.id, before: { status: p.status }, after: { status: 'CANCELLED' }, reason: inp.reason, ip: actor.ip });
    return { pledgeId: p.id };
  });
}

// ---------------------------------------------------------------------------------------------------------------- delivery

const deliverySchema = z.object({ pledgeId: uuid, lotId: uuid, receiverStaffId: uuid, geo: geoSchema.default({ status: 'UNAVAILABLE', reason: null }) }).strict();

/**
 * custody.handover.give — the person carrying a lot of an approved pledge hands it over at the institution
 * (PLEDGE_DELIVERY); `receiverStaffId` (another person, on another phone) weighs, photographs and confirms the institution
 * took it. The first delivery makes the pledge DELIVERING. pledging.carriers must be set (7#16).
 */
export async function startPledgeDelivery(db: DbOrTx, actor: Actor, input: unknown): Promise<{ handoverId: string; ref: string }> {
  assertCan(actor, 'custody.handover.give');
  const inp = parseInput(deliverySchema, input);
  await getRequiredSetting(db, 'pledging.carriers');
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'custody.handover.give');
    if (p.status !== 'APPROVED' && p.status !== 'DELIVERING') throw new ConflictError('This pledge\'s gold is not waiting to go to the institution.');
    if (lapsed(p)) throw new ConflictError(`This approval lapsed: the gold did not go within ${PLEDGE_APPROVAL_LAPSE_DAYS} days. Cancel it and propose again.`);
    const [pl] = await tx.select().from(pledgeLots).where(and(eq(pledgeLots.pledgeId, p.id), eq(pledgeLots.lotId, inp.lotId)));
    if (!pl || !pl.open) throw new NotFoundError('This lot is not in this pledge.');
    if (pl.deliveredAt) throw new ConflictError('This lot is already with the institution.');
    if (p.status === 'APPROVED') await tx.update(pledges).set({ status: 'DELIVERING', version: p.version + 1 }).where(eq(pledges.id, p.id));
    const h = await startHandover(tx, actor, {
      lotId: inp.lotId, purpose: 'PLEDGE_DELIVERY', to: { kind: 'INSTITUTION', locationId: null, staffId: inp.receiverStaffId, role: null },
      giverPhotoKeys: [], geo: inp.geo, jewelIds: null,
    });
    return { handoverId: h.handoverId, ref: h.ref };
  });
}

/** Release gate (Stage 4): a PLEDGE_DELIVERY of a lot of an approved pledge; a PLEDGE_COLLECTION once its release is paid. */
export async function pledgeReleaseGate(tx: Tx, input: { lotId: string; purpose: string }): Promise<ReleaseAuthorisation | null> {
  if (input.purpose !== 'PLEDGE_DELIVERY' && input.purpose !== 'PLEDGE_COLLECTION') return null;
  const [r] = await tx.select({ p: pledges, pl: pledgeLots }).from(pledgeLots).innerJoin(pledges, eq(pledges.id, pledgeLots.pledgeId))
    .where(and(eq(pledgeLots.lotId, input.lotId), eq(pledgeLots.open, true)));
  if (!r) return null;
  if (input.purpose === 'PLEDGE_DELIVERY') {
    return (r.p.status === 'APPROVED' || r.p.status === 'DELIVERING') && !r.pl.deliveredAt && !lapsed(r.p) ? { requestId: r.p.requestId, jewelIds: null } : null;
  }
  if (r.p.status === 'ACTIVE' && r.pl.releaseChangeId && r.pl.deliveredAt) {
    const [c] = await tx.select({ requestId: pledgeChanges.requestId }).from(pledgeChanges).where(eq(pledgeChanges.id, r.pl.releaseChangeId));
    return { requestId: c!.requestId, jewelIds: null };
  }
  return r.p.status === 'RELEASING' && r.p.releaseConfirmedBy && r.pl.deliveredAt ? { requestId: r.p.releaseRequestId, jewelIds: null } : null;
}

/** The hand-over was received within tolerance (in its transaction): PLEDGE_OUT at the institution, PLEDGE_RETURN back. */
export async function recordPledgeCustody(tx: Tx, actor: Actor, input: { lotId: string; handoverId: string; handoverRef: string; purpose: 'PLEDGE_DELIVERY' | 'PLEDGE_COLLECTION' }): Promise<void> {
  const [r] = await tx.select({ p: pledges, pl: pledgeLots }).from(pledgeLots).innerJoin(pledges, eq(pledges.id, pledgeLots.pledgeId))
    .where(and(eq(pledgeLots.lotId, input.lotId), eq(pledgeLots.open, true)));
  if (!r) throw new NotFoundError('The pledge of this lot was not found.');
  const [lot] = await tx.select({ status: goldLots.status, version: goldLots.version }).from(goldLots).where(eq(goldLots.id, input.lotId));
  const now = new Date();
  if (input.purpose === 'PLEDGE_DELIVERY') {
    await tx.insert(goldLotChanges).values({
      lotId: input.lotId, kind: 'PLEDGE_OUT', statusBefore: lot!.status, statusAfter: 'PLEDGED_OUT', recordedBy: actor.staffId,
      reason: `Pledged (${r.p.ref}); hand-over ${input.handoverRef}`,
    });
    await tx.update(goldLots).set({ status: 'PLEDGED_OUT', version: lot!.version + 1 }).where(eq(goldLots.id, input.lotId));
    await tx.update(pledgeLots).set({ deliveredAt: now, deliveryHandoverId: input.handoverId }).where(eq(pledgeLots.id, r.pl.id));
    const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(pledgeLots).where(and(eq(pledgeLots.pledgeId, r.p.id), eq(pledgeLots.open, true), isNull(pledgeLots.deliveredAt)));
    if (!left?.n) await completeActionItemsByDedupeKey(tx, `funding.pledgeToDeliver:${r.p.id}`, actor.staffId);
  } else {
    await tx.insert(goldLotChanges).values({
      lotId: input.lotId, kind: 'PLEDGE_RETURN', statusBefore: 'PLEDGED_OUT', statusAfter: r.pl.statusBefore, recordedBy: actor.staffId,
      reason: `Back from pledge ${r.p.ref}; hand-over ${input.handoverRef}`,
    });
    await tx.update(goldLots).set({ status: r.pl.statusBefore, version: lot!.version + 1 }).where(eq(goldLots.id, input.lotId));
    await tx.update(pledgeLots).set({ returnedAt: now, returnHandoverId: input.handoverId, open: false }).where(eq(pledgeLots.id, r.pl.id));
    await event(tx, actor, r.p.id, 'RETURNED', istToday(), { note: input.handoverRef });
    const [left] = await tx.select({ n: sql<number>`count(*)::int` }).from(pledgeLots).where(and(eq(pledgeLots.pledgeId, r.p.id), eq(pledgeLots.open, true)));
    // B2c: a part release — the pledge runs on; the collect item closes when its freed lots are all back.
    const [freed] = await tx.select({ n: sql<number>`count(*)::int` }).from(pledgeLots)
      .where(and(eq(pledgeLots.pledgeId, r.p.id), eq(pledgeLots.open, true), isNotNull(pledgeLots.releaseChangeId)));
    if (r.p.status === 'ACTIVE') {
      if (!freed?.n) await completeActionItemsByDedupeKey(tx, `funding.pledgeGoldToCollect:${r.p.id}`, actor.staffId);
    } else if (!left?.n) {
      await tx.update(pledges).set({ status: 'RELEASED', releasedAt: now, version: sql`${pledges.version} + 1` }).where(eq(pledges.id, r.p.id));
      await completeActionItemsByDedupeKey(tx, `funding.pledgeGoldToCollect:${r.p.id}`, actor.staffId);
    }
  }
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: input.purpose === 'PLEDGE_DELIVERY' ? 'pledge.lot_delivered' : 'pledge.lot_returned', entityType: 'pledge', entityId: r.p.id,
    after: { lotId: input.lotId, handover: input.handoverRef }, ip: actor.ip,
  });
}

// ---------------------------------------------------------------------------------------------------------------- receipt and money

const gramsToMg = (g: string) => Math.round(Number(g) * 1000);
const grams = z.string().trim().regex(/^\d{1,6}(\.\d{1,3})?$/, 'Grams, up to 3 decimals').transform(gramsToMg).pipe(mg);

const receiptSchema = z.object({
  pledgeId: uuid,
  receiptFileKey: z.string().regex(PLEDGE_FILE_KEY, 'Upload the receipt photo again'),
  institutionPledgeNo: z.string().trim().min(1, 'The institution\'s pledge number').max(60),
  receiptDate: isoDate,
  receivedPaise: positivePaise,
  rateBpsPerYear: z.number().int().min(1).max(10_000),
  chargesPaise: paise,
  dueDate: isoDate,
  institutionGrossGrams: grams,
  institutionNetGrams: grams,
  institutionValuationPaise: paise.nullable().default(null),
  nameOnReceipt: z.string().trim().min(2).max(120),
}).strict().refine((v) => v.dueDate > v.receiptDate, { message: 'After the receipt date', path: ['dueDate'] })
  .refine((v) => v.institutionNetGrams <= v.institutionGrossGrams, { message: 'Not above the gross weight', path: ['institutionNetGrams'] });

/**
 * pledges.manage — the Banker records the institution's receipt (photo mandatory, DV 7.103; fields DV 7.104) once every
 * lot is there. Less money than proposed by more than 5 %, or a higher rate, needs an MD (DV 7.100–7.102); more money is
 * refused. The institution's weight beyond the custody tolerance alerts the OH (DV 7.106). Accounts confirms next (≠).
 */
export async function recordPledgeReceipt(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string; needsMd: boolean; weightDifferenceMg: number }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(receiptSchema, input);
  if (PLEDGE_FILE_KEY.exec(inp.receiptFileKey)?.[1] !== inp.pledgeId) throw new ValidationError('Upload the receipt photo again (the file does not belong to this pledge).');
  const { weightToleranceMg } = await weighingTolerance(db);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (p.status !== 'DELIVERING') throw new ConflictError('This pledge is not waiting for its receipt.');
    if (p.receiptConfirmedBy) throw new ConflictError('This receipt is already confirmed.');
    const lots = await tx.select().from(pledgeLots).where(eq(pledgeLots.pledgeId, p.id));
    if (lots.some((l) => !l.deliveredAt)) throw new ValidationError('Every lot must reach the institution before its receipt is recorded.');
    const gap = pledgeAmountGap(p.amountPaise, BigInt(inp.receivedPaise));
    if (gap === 'MORE') throw new ValidationError('More than the approved amount: a larger pledge needs its own approval.', { receivedPaise: 'Not above the approved amount' });
    const needsMd = gap === 'NEEDS_MD' || inp.rateBpsPerYear > p.rateBpsPerYear;
    const ours = lots.reduce((s, l) => s + l.grossMg, 0);
    const diff = inp.institutionGrossGrams - ours;
    await tx.update(pledges).set({
      receiptFileKey: inp.receiptFileKey, institutionPledgeNo: inp.institutionPledgeNo, receiptDate: inp.receiptDate, receivedPaise: BigInt(inp.receivedPaise),
      receiptRateBpsPerYear: inp.rateBpsPerYear, chargesPaise: BigInt(inp.chargesPaise), dueDate: inp.dueDate, institutionGrossMg: inp.institutionGrossGrams,
      institutionNetMg: inp.institutionNetGrams, institutionValuationPaise: inp.institutionValuationPaise === null ? null : BigInt(inp.institutionValuationPaise),
      nameOnReceipt: inp.nameOnReceipt, receiptRecordedBy: actor.staffId, receiptRecordedAt: new Date(), gapAcceptedBy: null, gapAcceptedAt: null, version: p.version + 1,
    }).where(eq(pledges.id, p.id));
    await event(tx, actor, p.id, 'RECEIPT_RECORDED', inp.receiptDate, { amountPaise: BigInt(inp.receivedPaise), note: inp.institutionPledgeNo });
    await createActionItem(tx, item(p, 'funding.pledgeReceiptToConfirm', 'ACCOUNTS'));
    if (needsMd) await createActionItem(tx, item(p, 'funding.pledgeGapToAccept', 'MD'));
    if (Math.abs(diff) > weightToleranceMg) await createActionItem(tx, item(p, 'funding.pledgeWeightDifference', 'OH', { grams: (diff / 1000).toFixed(3) }));
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'pledge.receipt_recorded', entityType: 'pledge', entityId: p.id,
      after: { institutionPledgeNo: inp.institutionPledgeNo, receivedPaise: inp.receivedPaise, rateBps: inp.rateBpsPerYear, dueDate: inp.dueDate, weightDifferenceMg: diff, needsMd }, ip: actor.ip,
    });
    return { pledgeId: p.id, needsMd, weightDifferenceMg: diff };
  });
}

const needsGapAcceptance = (p: PledgeRow) =>
  p.receivedPaise !== null && (pledgeAmountGap(p.amountPaise, p.receivedPaise) === 'NEEDS_MD' || (p.receiptRateBpsPerYear ?? 0) > p.rateBpsPerYear);

/** pledges.gap.accept — an MD accepts a receipt with less money (beyond 5 %) or a higher rate than approved. */
export async function acceptPledgeGap(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string }> {
  assertCan(actor, 'pledges.gap.accept');
  const inp = parseInput(z.object({ pledgeId: uuid, note: reason }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.gap.accept');
    if (!p.receiptRecordedBy || p.receiptConfirmedBy || !needsGapAcceptance(p)) throw new ConflictError('This receipt does not wait for an MD.');
    await tx.update(pledges).set({ gapAcceptedBy: actor.staffId, gapAcceptedAt: new Date(), version: p.version + 1 }).where(eq(pledges.id, p.id));
    await completeActionItemsByDedupeKey(tx, `funding.pledgeGapToAccept:${p.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.gap_accepted', entityType: 'pledge', entityId: p.id, after: { receivedPaise: String(p.receivedPaise), rateBps: p.receiptRateBpsPerYear }, reason: inp.note, ip: actor.ip });
    return { pledgeId: p.id };
  });
}

/** pledges.receipt.confirm — Accounts (≠ who recorded it) confirms the receipt against the photo (DV 7.105). */
export async function confirmPledgeReceipt(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string }> {
  assertCan(actor, 'pledges.receipt.confirm');
  const inp = parseInput(z.object({ pledgeId: uuid }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.receipt.confirm');
    if (!p.receiptRecordedBy) throw new ValidationError('The Banker has not recorded the receipt yet.');
    if (p.receiptConfirmedBy) throw new ConflictError('This receipt is already confirmed.');
    assertDifferentPeople(p.receiptRecordedBy, actor.staffId, 'record and confirm the same receipt');
    if (needsGapAcceptance(p) && !p.gapAcceptedBy) throw new ValidationError('An MD must first accept the lower amount or higher rate on this receipt.');
    await tx.update(pledges).set({ receiptConfirmedBy: actor.staffId, receiptConfirmedAt: new Date(), version: p.version + 1 }).where(eq(pledges.id, p.id));
    await event(tx, actor, p.id, 'RECEIPT_CONFIRMED', istToday());
    await completeActionItemsByDedupeKey(tx, `funding.pledgeReceiptToConfirm:${p.id}`, actor.staffId);
    await createActionItem(tx, item(p, 'funding.pledgeMoneyToConfirm', 'ACCOUNTS'));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.receipt_confirmed', entityType: 'pledge', entityId: p.id, after: { confirmed: true }, ip: actor.ip });
    return { pledgeId: p.id };
  });
}

async function bankAccountCode(tx: DbOrTx, accountId: string): Promise<{ code: string; id: string }> {
  const [a] = await tx.select({ id: ledgerAccounts.id, code: ledgerAccounts.code, kind: ledgerAccounts.kind, unavailable: ledgerAccounts.unavailable }).from(ledgerAccounts).where(eq(ledgerAccounts.id, accountId));
  if (!a || a.kind !== 'BANK') throw new ValidationError('Choose one of MMGC\'s bank accounts.', { accountId: 'Choose a bank account' });
  if (a.unavailable) throw new ValidationError('That bank account is marked unavailable.', { accountId: 'Choose another account' });
  return { code: a.code, id: a.id };
}

/** The pledge's ledger accounts (created once): its loan, its interest payable, and the shared expense / charges heads. */
export async function pledgeAccounts(tx: DbOrTx, p: { ref: string; branchId: string; memberId: string; institutionBranchId: string }, borrowedAs: 'LOAN_FROM_MEMBER' | 'LOAN_FROM_INSTITUTION') {
  const [x] = await tx.select({ member: ipmMembers.fullName, memberRef: ipmMembers.ref, inst: institutions.name }).from(ipmMembers)
    .innerJoin(institutionBranches, eq(institutionBranches.id, p.institutionBranchId))
    .innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId)).where(eq(ipmMembers.id, p.memberId));
  const lender = borrowedAs === 'LOAN_FROM_MEMBER' ? `${x!.member} (${x!.memberRef})` : `${x!.inst}, in ${x!.member}'s name (${x!.memberRef})`;
  const loan = await ensureAccount(tx, { code: `PLEDGE_LOAN:${p.ref}`, name: `Pledge loan ${p.ref} · ${lender}`, type: 'LIABILITY', kind: 'PLEDGE_LOAN', branchId: p.branchId });
  const payable = await ensureAccount(tx, { code: `PLEDGE_INTEREST_PAYABLE:${p.ref}`, name: `Interest owed on pledge ${p.ref}`, type: 'LIABILITY', kind: 'INTEREST_PAYABLE', branchId: p.branchId });
  await ensureAccount(tx, { code: 'PLEDGE_INTEREST_EXPENSE', name: 'Interest on pledges (cost of funds)', type: 'EXPENSE', kind: 'INTEREST_EXPENSE' });
  await ensureAccount(tx, { code: 'PLEDGE_CHARGES', name: 'Pledge charges deducted by institutions', type: 'EXPENSE', kind: 'OTHER' });
  return { loan: { id: loan.id, code: `PLEDGE_LOAN:${p.ref}` }, payable: { id: payable.id, code: `PLEDGE_INTEREST_PAYABLE:${p.ref}` }, expenseCode: 'PLEDGE_INTEREST_EXPENSE', chargesCode: 'PLEDGE_CHARGES' };
}

const moneySchema = z.object({ pledgeId: uuid, moneyInDate: isoDate, accountId: uuid }).strict();

/**
 * pledges.money — Accounts confirms the money came in, from the bank statement (DV 7.107), by pledging.moneyRoute (into
 * the member's account and on to MMGC's the same day, or straight to MMGC's bank; cash waits for the CA's cash rule).
 * Ledger PLEDGE_RECEIPT per pledging.accounting (unset → refused; the pledge stays DELIVERING): Dr bank (net), Dr charges,
 * Cr the pledge loan (the amount lent). The pledge is ACTIVE; interest runs from this day.
 */
export async function confirmPledgeMoney(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string; transactionId: string }> {
  assertCan(actor, 'pledges.money');
  const inp = parseInput(moneySchema, input);
  if (inp.moneyInDate > istToday()) throw new ValidationError('Not a future date.', { moneyInDate: 'Not in the future' });
  const route = await getRequiredSetting(db, 'pledging.moneyRoute');
  const accounting = await getRequiredSetting(db, 'pledging.accounting');
  if (route.into === 'CASH') throw new ValidationError('Pledge money in cash waits for the CA\'s cash rule (Settings: funding cash). Use a bank account.');
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.money');
    if (p.status !== 'DELIVERING' || !p.receiptConfirmedBy) throw new ConflictError('This pledge is not waiting for its money (its receipt must be confirmed first).');
    if (inp.moneyInDate < p.receiptDate!) throw new ValidationError('Not before the receipt date.', { moneyInDate: 'On or after the receipt date' });
    const bank = await bankAccountCode(tx, inp.accountId);
    const acc = await pledgeAccounts(tx, p, accounting.borrowedAs);
    const gross = p.receivedPaise!;
    const charges = p.chargesPaise ?? 0n;
    const net = gross - charges;
    if (net <= 0n) throw new ValidationError('The charges are not less than the amount lent.');
    const entries: { accountCode: string; side: 'DR' | 'CR'; amountPaise: bigint }[] = [{ accountCode: bank.code, side: 'DR', amountPaise: net }];
    if (route.into === 'MEMBER_THEN_MMGC_SAME_DAY') {
      const [ma] = await tx.select({ code: ledgerAccounts.code }).from(ipmMemberAccounts).innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ipmMemberAccounts.ledgerAccountId))
        .where(and(eq(ipmMemberAccounts.memberId, p.memberId), isNull(ipmMemberAccounts.retiredAt))).orderBy(desc(ipmMemberAccounts.verifiedAt)).limit(1);
      if (!ma) throw new ValidationError('The member has no verified bank account for the money to come through (Settings: pledge money route).');
      entries.push({ accountCode: ma.code, side: 'DR', amountPaise: net }, { accountCode: ma.code, side: 'CR', amountPaise: net });
    }
    if (charges > 0n) entries.push({ accountCode: acc.chargesCode, side: 'DR', amountPaise: charges });
    entries.push({ accountCode: acc.loan.code, side: 'CR', amountPaise: gross });
    const t = await post(tx, actor, {
      kind: 'PLEDGE_RECEIPT', businessDate: inp.moneyInDate, branchId: p.branchId, source: { type: 'pledge', id: p.id },
      narration: `Pledge ${p.ref}: ₹ lent by the institution (${p.institutionPledgeNo})`, entries,
    });
    await tx.update(pledges).set({
      status: 'ACTIVE', moneyInDate: inp.moneyInDate, moneyInBy: actor.staffId, moneyInAccountId: bank.id, moneyInTransactionId: t.transactionId,
      loanAccountId: acc.loan.id, interestPayableAccountId: acc.payable.id, version: p.version + 1,
    }).where(eq(pledges.id, p.id));
    await event(tx, actor, p.id, 'MONEY_IN', inp.moneyInDate, { amountPaise: gross });
    await completeActionItemsByDedupeKey(tx, `funding.pledgeMoneyToConfirm:${p.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.money_in', entityType: 'pledge', entityId: p.id, after: { status: 'ACTIVE', moneyInDate: inp.moneyInDate, transactionId: t.transactionId }, ip: actor.ip });
    return { pledgeId: p.id, transactionId: t.transactionId };
  });
}

// ---------------------------------------------------------------------------------------------------------------- accrual

const termsOf = (p: PledgeRow) => ({
  principalPaise: p.receivedPaise!, rateBpsPerYear: p.receiptRateBpsPerYear!, method: p.interestMethod as PledgeInterestMethod, minimumDays: p.minimumDays, startDate: p.moneyInDate!,
});

async function accruedSoFar(tx: DbOrTx, pledgeId: string): Promise<bigint> {
  const [r] = await tx.select({ s: sql<string>`coalesce(sum(${pledgeEvents.amountPaise}), 0)` }).from(pledgeEvents)
    .where(and(eq(pledgeEvents.pledgeId, pledgeId), eq(pledgeEvents.kind, 'INTEREST_ACCRUED')));
  return BigInt(r?.s ?? '0');
}

/**
 * B2c: the terms interest runs on now. After a confirmed principal change (an amount change at a renewal, a part release)
 * interest runs on the new amount from its effective day, with no least-days rule, on top of what was owed to that day
 * (carried). Before any change: the receipt's terms from the money-in day.
 */
export type CurrentTerms = { terms: ReturnType<typeof termsOf>; basePaise: bigint; principalPaise: bigint };
export async function currentTerms(tx: DbOrTx, p: PledgeRow): Promise<CurrentTerms> {
  const t = termsOf(p);
  const [c] = await tx.select().from(pledgeChanges).where(and(eq(pledgeChanges.pledgeId, p.id), isNotNull(pledgeChanges.confirmedAt)))
    .orderBy(desc(pledgeChanges.confirmedAt)).limit(1);
  if (!c) return { terms: t, basePaise: 0n, principalPaise: t.principalPaise };
  return { terms: { ...t, principalPaise: c.newPrincipalPaise, startDate: c.effectiveDate!, minimumDays: 0 }, basePaise: c.carriedInterestPaise!, principalPaise: c.newPrincipalPaise };
}
/** All interest owed on the pledge to `asOf` under the current terms (cumulative since the money came in). */
export const owedWith = (ct: CurrentTerms, asOf: string): bigint => (asOf < ct.terms.startDate ? ct.basePaise : ct.basePaise + pledgeInterestOwed(ct.terms, asOf));

/** Accrues one pledge to `asOf` (the pledge locked): posts the difference to what is payable. Returns the paise posted. */
async function accrueOne(tx: DbOrTx, p: PledgeRow, asOf: string): Promise<bigint> {
  if (!p.moneyInDate || asOf < p.moneyInDate || !p.interestPayableAccountId) return 0n;
  const owed = owedWith(await currentTerms(tx, p), asOf);
  const already = await accruedSoFar(tx, p.id);
  const diff = owed - already;
  if (diff <= 0n) return 0n;
  const [done] = await tx.select({ id: pledgeEvents.id }).from(pledgeEvents)
    .where(and(eq(pledgeEvents.pledgeId, p.id), eq(pledgeEvents.kind, 'INTEREST_ACCRUED'), eq(pledgeEvents.onDate, asOf)));
  if (done) return 0n;
  const id = randomUUID();
  const t = await post(tx, null, {
    kind: 'PLEDGE_INTEREST', businessDate: asOf, branchId: p.branchId, source: { type: 'pledge_accrual', id }, narration: `Interest owed on pledge ${p.ref} to ${asOf}`,
    entries: [{ accountCode: 'PLEDGE_INTEREST_EXPENSE', side: 'DR', amountPaise: diff }, { accountCode: `PLEDGE_INTEREST_PAYABLE:${p.ref}`, side: 'CR', amountPaise: diff }],
  });
  await tx.insert(pledgeEvents).values({ id, pledgeId: p.id, kind: 'INTEREST_ACCRUED', onDate: asOf, amountPaise: diff, cumulativePaise: owed, transactionId: t.transactionId });
  return diff;
}

/**
 * Daily job (worker): every pledge with money in and its release not yet paid accrues to `asOf` (contract pledgeAccrual;
 * one INTEREST_ACCRUED per pledge per day — a replay posts nothing). Also lists approvals that lapsed undelivered.
 */
export async function runPledgeAccrual(db: DbOrTx, asOf: string = istToday()): Promise<{ pledges: number; postedPaise: bigint; lapsed: string[] }> {
  const live = await db.select({ id: pledges.id }).from(pledges).where(and(inArray(pledges.status, ['ACTIVE', 'RELEASING']), isNull(pledges.releaseTransactionId)));
  let n = 0;
  let total = 0n;
  for (const { id } of live) {
    const posted = await db.transaction(async (tx) => {
      const [p] = await tx.select().from(pledges).where(eq(pledges.id, id)).for('update');
      return p && !p.releaseTransactionId ? accrueOne(tx, p, asOf) : 0n;
    });
    if (posted > 0n) { n++; total += posted; }
  }
  const approved = await db.select().from(pledges).where(eq(pledges.status, 'APPROVED'));
  const lapsedRefs = approved.filter((p) => lapsed(p)).map((p) => p.ref);
  return { pledges: n, postedPaise: total, lapsed: lapsedRefs };
}

// ---------------------------------------------------------------------------------------------------------------- release

/** pledges.manage — the Banker asks to release a pledge (PLEDGE_RELEASE, chain per pledging.approvalLimits). */
export async function requestPledgeRelease(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ pledgeId: uuid, reason }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (p.status !== 'ACTIVE') throw new ConflictError('Only an active pledge is released.');
    if (p.releaseRequestId) {
      const [r] = await tx.select({ ref: requests.ref, status: requests.status }).from(requests).where(eq(requests.id, p.releaseRequestId));
      if (r && (r.status === 'PENDING' || r.status === 'RETURNED' || r.status === 'COMPLETED')) throw new ConflictError(`Release request ${r.ref} is already raised.`);
    }
    const ct = await currentTerms(tx, p);
    const interest = maxBig(owedWith(ct, istToday()) - (await interestPaidToPayable(tx, p.id)), 0n);
    const [open] = await tx.select({ id: pledgeChanges.id }).from(pledgeChanges).where(and(eq(pledgeChanges.pledgeId, p.id), isNull(pledgeChanges.confirmedAt), isNull(pledgeChanges.cancelledAt)));
    if (open) throw new ConflictError('An amount change or part release of this pledge is open. Finish or cancel it first.');
    const r = await raiseRequest(tx, actor, {
      type: 'PLEDGE_RELEASE', subject: { type: 'PLEDGE', id: p.id }, amountPaise: String(ct.principalPaise),
      data: { pledgeId: p.id, ref: p.ref, principalPaise: String(ct.principalPaise), interestPaise: String(interest), reason: inp.reason, closingRequestId: null },
    });
    await tx.update(pledges).set({ releaseRequestId: r.requestId, releaseReason: inp.reason, version: p.version + 1 }).where(eq(pledges.id, p.id));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.release_requested', entityType: 'pledge', entityId: p.id, after: { request: r.ref }, reason: inp.reason, ip: actor.ip });
    return { requestId: r.requestId, ref: r.ref };
  });
}

async function startReleasing(tx: DbOrTx, actor: Actor | null, p: PledgeRow, set: Partial<typeof pledges.$inferInsert>) {
  await tx.update(pledges).set({ status: 'RELEASING', releaseApprovedAt: new Date(), ...set, version: p.version + 1 }).where(eq(pledges.id, p.id));
  await createActionItem(tx, item(p, 'funding.pledgeReleaseToPay', 'ACCOUNTS'));
  await recordAudit(tx, { actorStaffId: actor?.staffId ?? null, action: 'pledge.releasing', entityType: 'pledge', entityId: p.id, before: { status: p.status }, after: { status: 'RELEASING', ...set }, ip: actor?.ip ?? null });
}

/** pledges.manage — an approved PLEDGE_RELEASE: the pledge is RELEASING; Accounts is asked to pay. */
export async function applyPledgeRelease(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ pledgeId: uuid }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (p.status !== 'ACTIVE' || !p.releaseRequestId) throw new ConflictError('This pledge has no release waiting.');
    const [r] = await tx.select().from(requests).where(eq(requests.id, p.releaseRequestId));
    if (!r || r.status !== 'COMPLETED' || r.withdrawnAt) throw new ValidationError('The release request is not approved yet.');
    await startReleasing(tx, actor, p, {});
    await closeToCompleteItem(tx, r.id, actor.staffId);
    return { pledgeId: p.id };
  });
}

const releasePaySchema = z.object({
  pledgeId: uuid, paidOn: isoDate, interestPaise: paise, fromAccountId: uuid, paymentRef: z.string().trim().min(3, 'The bank reference').max(60),
  slipFileKey: z.string().regex(PLEDGE_FILE_KEY, 'Upload the release slip again'),
}).strict();

/** pledges.money — Accounts records the release payment (principal + the interest and charges the institution took) and the slip (DV 7.144). */
export async function recordPledgeReleasePayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string }> {
  assertCan(actor, 'pledges.money');
  const inp = parseInput(releasePaySchema, input);
  if (PLEDGE_FILE_KEY.exec(inp.slipFileKey)?.[1] !== inp.pledgeId) throw new ValidationError('Upload the release slip again (the file does not belong to this pledge).');
  if (inp.paidOn > istToday()) throw new ValidationError('Not a future date.', { paidOn: 'Not in the future' });
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.money');
    if (p.status !== 'RELEASING' || p.releaseConfirmedBy) throw new ConflictError('This pledge is not waiting for its release payment.');
    if (inp.paidOn < p.moneyInDate!) throw new ValidationError('Not before the money came in.', { paidOn: 'After the money in' });
    await bankAccountCode(tx, inp.fromAccountId);
    await tx.update(pledges).set({
      releasePaidOn: inp.paidOn, releaseInterestPaise: BigInt(inp.interestPaise), releaseFromAccountId: inp.fromAccountId, releasePaymentRef: inp.paymentRef,
      releaseSlipFileKey: inp.slipFileKey, releasePaidBy: actor.staffId, version: p.version + 1,
    }).where(eq(pledges.id, p.id));
    const principal = (await currentTerms(tx, p)).principalPaise;
    await event(tx, actor, p.id, 'RELEASE_PAID', inp.paidOn, { amountPaise: principal + BigInt(inp.interestPaise), note: inp.paymentRef });
    await completeActionItemsByDedupeKey(tx, `funding.pledgeReleaseToPay:${p.id}`, actor.staffId);
    await createActionItem(tx, item(p, 'funding.pledgeReleasePaymentToConfirm', 'ACCOUNTS'));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.release_paid', entityType: 'pledge', entityId: p.id, after: { paidOn: inp.paidOn, interestPaise: inp.interestPaise }, ip: actor.ip });
    return { pledgeId: p.id };
  });
}

/**
 * pledges.money — a second person (≠ who recorded it) confirms the release payment against the bank statement. Interest
 * accrues to the payment day first; ledger PLEDGE_RELEASE: Dr the pledge loan, Dr interest payable (all accrued), the
 * difference to what was paid to interest expense, Cr the bank. The gold may now be collected (PLEDGE_COLLECTION).
 */
export async function confirmPledgeReleasePayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string; transactionId: string }> {
  assertCan(actor, 'pledges.money');
  const inp = parseInput(z.object({ pledgeId: uuid }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.money');
    if (p.status !== 'RELEASING' || !p.releasePaidBy || p.releaseConfirmedBy) throw new ConflictError('This release payment is not waiting to be confirmed.');
    assertDifferentPeople(p.releasePaidBy, actor.staffId, 'record and confirm the same release payment');
    await accrueOne(tx, p, p.releasePaidOn!);
    // B2: interest already paid while the pledge ran cleared part of what was owed; only the rest is payable now.
    const accrued = (await accruedSoFar(tx, p.id)) - (await interestPaidToPayable(tx, p.id));
    const paidInterest = p.releaseInterestPaise!;
    const [bank] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, p.releaseFromAccountId!));
    const principal = (await currentTerms(tx, p)).principalPaise;
    const entries: { accountCode: string; side: 'DR' | 'CR'; amountPaise: bigint }[] = [{ accountCode: `PLEDGE_LOAN:${p.ref}`, side: 'DR', amountPaise: principal }];
    if (accrued > 0n) entries.push({ accountCode: `PLEDGE_INTEREST_PAYABLE:${p.ref}`, side: 'DR', amountPaise: accrued });
    if (paidInterest > accrued) entries.push({ accountCode: 'PLEDGE_INTEREST_EXPENSE', side: 'DR', amountPaise: paidInterest - accrued });
    if (paidInterest < accrued) entries.push({ accountCode: 'PLEDGE_INTEREST_EXPENSE', side: 'CR', amountPaise: accrued - paidInterest });
    entries.push({ accountCode: bank!.code, side: 'CR', amountPaise: principal + paidInterest });
    const t = await post(tx, actor, {
      kind: 'PLEDGE_RELEASE', businessDate: p.releasePaidOn!, branchId: p.branchId, source: { type: 'pledge', id: p.id },
      narration: `Pledge ${p.ref} released: money borrowed and interest paid (${p.releasePaymentRef})`, entries,
    });
    await tx.update(pledges).set({ releaseConfirmedBy: actor.staffId, releaseConfirmedAt: new Date(), releaseTransactionId: t.transactionId, version: sql`${pledges.version} + 1` }).where(eq(pledges.id, p.id));
    await event(tx, actor, p.id, 'RELEASE_CONFIRMED', p.releasePaidOn!, { amountPaise: principal + paidInterest });
    await completeActionItemsByDedupeKey(tx, `funding.pledgeReleasePaymentToConfirm:${p.id}`, actor.staffId);
    await closePledgeItems(tx, p.id, DUE_ITEM_KINDS, actor.staffId);
    await createActionItem(tx, item(p, 'funding.pledgeGoldToCollect', 'BANKER'));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.release_confirmed', entityType: 'pledge', entityId: p.id, after: { transactionId: t.transactionId, accruedPaise: String(accrued), paidInterestPaise: String(paidInterest) }, ip: actor.ip });
    return { pledgeId: p.id, transactionId: t.transactionId };
  });
}

const collectionSchema = z.object({ pledgeId: uuid, lotId: uuid, carrierStaffId: uuid, geo: geoSchema.default({ status: 'UNAVAILABLE', reason: null }) }).strict();

/**
 * custody.handover.give — once the release is paid, a Banker starts the collection of a lot at the institution
 * (PLEDGE_COLLECTION); the carrier, on their own phone, weighs, photographs and confirms it — the lot is theirs to bring
 * back to the locker first (DV 7.142), and PLEDGE_RETURN puts it back to its status before.
 */
export async function startPledgeCollection(db: DbOrTx, actor: Actor, input: unknown): Promise<{ handoverId: string; ref: string }> {
  assertCan(actor, 'custody.handover.give');
  const inp = parseInput(collectionSchema, input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'custody.handover.give');
    const [pl] = await tx.select().from(pledgeLots).where(and(eq(pledgeLots.pledgeId, p.id), eq(pledgeLots.lotId, inp.lotId)));
    const partFreed = p.status === 'ACTIVE' && !!pl?.releaseChangeId;
    if (!partFreed && (p.status !== 'RELEASING' || !p.releaseConfirmedBy)) throw new ConflictError('The gold is collected once the release payment is confirmed.');
    if (!pl || !pl.open || !pl.deliveredAt) throw new NotFoundError('This lot is not at the institution on this pledge.');
    const h = await startHandover(tx, actor, {
      lotId: inp.lotId, purpose: 'PLEDGE_COLLECTION', to: { kind: 'STAFF', locationId: null, staffId: inp.carrierStaffId, role: null },
      giverPhotoKeys: [], geo: inp.geo, jewelIds: null,
    });
    return { handoverId: h.handoverId, ref: h.ref };
  });
}

/**
 * 3b's closing hook (PDF §7.4 "if the gold is pledged with a bank, raises and links the release automatically"): a
 * customer closes a loan whose lot is pledged. When pledging.approvalLimits.closingRelease says the closing's approval
 * is enough, the pledge goes straight to RELEASING (linked to the loan); otherwise the Banker is asked to raise the
 * release. Never throws for a missing setting (the closing goes on; the Banker's item says what to set).
 */
export async function releaseForClosing(tx: Tx, input: { lotId: string; loanId: string; subHead: string }): Promise<void> {
  const [r] = await tx.select({ p: pledges }).from(pledgeLots).innerJoin(pledges, eq(pledges.id, pledgeLots.pledgeId))
    .where(and(eq(pledgeLots.lotId, input.lotId), eq(pledgeLots.open, true)));
  if (!r || r.p.status !== 'ACTIVE') return;
  const [p] = await tx.select().from(pledges).where(eq(pledges.id, r.p.id)).for('update');
  let direct = false;
  try {
    direct = (await getRequiredSetting(tx, 'pledging.approvalLimits')).closingRelease === 'CLOSING_APPROVAL_IS_ENOUGH';
  } catch (e) {
    if (!(e instanceof SettingNotSetError)) throw e;
  }
  if (direct && !p!.releaseRequestId) {
    await startReleasing(tx, null, p!, { releaseForLoanId: input.loanId, releaseReason: `Customer closing loan ${input.subHead}` });
  } else {
    await createActionItem(tx, item(p!, 'funding.pledgeReleaseForClosing', 'BANKER', { subHead: input.subHead }));
  }
}

// ---------------------------------------------------------------------------------------------------------------- reads

export interface PledgeSummary {
  id: string; ref: string; status: PledgeStatus; memberName: string; memberRef: string; institution: string; amountPaise: bigint; receivedPaise: bigint | null;
  dueDate: string | null; lots: number; accruedPaise: bigint;
}

/** pledges.view — the pledges in the actor's branches, open first. */
export async function listPledges(db: DbOrTx, actor: Actor, filter: { open?: boolean } = {}): Promise<PledgeSummary[]> {
  assertCan(actor, 'pledges.view');
  const rows = await db.select({
    p: pledges, memberName: ipmMembers.fullName, memberRef: ipmMembers.ref, inst: institutions.name, ib: institutionBranches.name,
    lots: sql<number>`(SELECT count(*)::int FROM pledge_lots pl WHERE pl.pledge_id = ${pledges.id})`,
    accrued: sql<string>`(SELECT coalesce(sum(e.amount_paise), 0) FROM pledge_events e WHERE e.pledge_id = ${pledges.id} AND e.kind = 'INTEREST_ACCRUED')`,
  }).from(pledges).innerJoin(ipmMembers, eq(ipmMembers.id, pledges.memberId)).innerJoin(institutionBranches, eq(institutionBranches.id, pledges.institutionBranchId))
    .innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId))
    .where(filter.open ? inArray(pledges.status, [...OPEN_STATUSES]) : undefined).orderBy(desc(pledges.proposedAt));
  return rows.filter((r) => can(actor, 'pledges.view', { branchId: r.p.branchId })).map((r) => ({
    id: r.p.id, ref: r.p.ref, status: r.p.status, memberName: r.memberName, memberRef: r.memberRef, institution: `${r.inst} · ${r.ib}`, amountPaise: r.p.amountPaise,
    receivedPaise: r.p.receivedPaise, dueDate: r.p.dueDate, lots: r.lots, accruedPaise: BigInt(r.accrued),
  }));
}

export interface PledgeDetail {
  pledge: PledgeRow;
  member: { id: string; ref: string; name: string };
  institution: { id: string; name: string; branchName: string; type: string };
  lots: {
    lotId: string; lotNo: string; grossMg: number; netMg: number; customerName: string | null; loanId: string | null; subHead: string | null; deliveredAt: Date | null; returnedAt: Date | null;
    open: boolean; location: string; holderStaffId: string | null; pendingHandover: { ref: string; purpose: string } | null;
    /** B2c: freed by a confirmed part release (collected while the pledge runs on). */
    freed: boolean;
  }[];
  events: { kind: string; onDate: string; amountPaise: bigint | null; cumulativePaise: bigint | null; note: string | null; by: string | null }[];
  request: { id: string; ref: string; status: string } | null;
  releaseRequest: { id: string; ref: string; status: string } | null;
  accruedPaise: bigint;
  owedTodayPaise: bigint | null;
  lapsed: boolean;
  needsMd: boolean;
  people: Record<string, string>;
  bankAccounts: { id: string; name: string }[];
  staff: { id: string; name: string }[];
  /** B2: renewals, interest paid while running, the institution's notices and margin calls; the working due date. */
  renewals: (typeof pledgeRenewals.$inferSelect)[];
  interestPayments: (typeof pledgeInterestPayments.$inferSelect)[];
  notices: (typeof pledgeNotices.$inferSelect)[];
  interestPaidPaise: bigint;
  /** B2c: what is borrowed now; amount changes and part releases (with their requests); complaints about jewels that came back. */
  principalPaise: bigint | null;
  changes: (typeof pledgeChanges.$inferSelect & { request: { id: string; ref: string; status: string } | null })[];
  complaints: (typeof pledgeComplaints.$inferSelect)[];
  workingDueDate: string | null;
}

/** pledges.view — one pledge with its lots (and where each is), history, requests and what is owed today. */
export async function getPledge(db: DbOrTx, actor: Actor, pledgeId: string): Promise<PledgeDetail | null> {
  assertCan(actor, 'pledges.view');
  if (!uuid.safeParse(pledgeId).success) return null;
  const [p] = await db.select().from(pledges).where(eq(pledges.id, pledgeId));
  if (!p || !can(actor, 'pledges.view', { branchId: p.branchId })) return null;
  const [[m], [ib], lots, evs, reqs, accts, people] = await Promise.all([
    db.select().from(ipmMembers).where(eq(ipmMembers.id, p.memberId)),
    db.select({ b: institutionBranches, i: institutions }).from(institutionBranches).innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId))
      .where(eq(institutionBranches.id, p.institutionBranchId)),
    db.select({ pl: pledgeLots, lotNo: goldLots.lotNo, location: goldLots.location, holder: goldLots.holderStaffId, customer: customers.fullName, subHead: loans.subHead })
      .from(pledgeLots).innerJoin(goldLots, eq(goldLots.id, pledgeLots.lotId)).leftJoin(customers, eq(customers.id, pledgeLots.customerId)).leftJoin(loans, eq(loans.id, pledgeLots.loanId))
      .where(eq(pledgeLots.pledgeId, p.id)).orderBy(asc(goldLots.lotNo)),
    db.select({ e: pledgeEvents, by: staff.name }).from(pledgeEvents).leftJoin(staff, eq(staff.id, pledgeEvents.recordedBy)).where(eq(pledgeEvents.pledgeId, p.id))
      .orderBy(asc(pledgeEvents.onDate), asc(pledgeEvents.createdAt)),
    db.select({ id: requests.id, ref: requests.ref, status: requests.status }).from(requests)
      .where(inArray(requests.id, [p.requestId, p.releaseRequestId].filter((x): x is string => !!x))),
    db.select({ id: ledgerAccounts.id, name: ledgerAccounts.name }).from(ledgerAccounts).where(and(eq(ledgerAccounts.kind, 'BANK'), eq(ledgerAccounts.unavailable, false))).orderBy(asc(ledgerAccounts.name)),
    db.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.active, true)).orderBy(asc(staff.name)),
  ]);
  const pending = lots.length
    ? await db.select({ lotId: custodyHandovers.lotId, ref: custodyHandovers.ref, purpose: custodyHandovers.purpose }).from(custodyHandovers)
      .where(and(inArray(custodyHandovers.lotId, lots.map((l) => l.pl.lotId)), eq(custodyHandovers.status, 'PENDING_RECEIPT')))
    : [];
  const [changes, complaints, ct] = await Promise.all([
    db.select().from(pledgeChanges).where(eq(pledgeChanges.pledgeId, p.id)).orderBy(asc(pledgeChanges.raisedAt)),
    db.select().from(pledgeComplaints).where(eq(pledgeComplaints.pledgeId, p.id)).orderBy(asc(pledgeComplaints.raisedAt)),
    p.moneyInDate ? currentTerms(db, p) : Promise.resolve(null),
  ]);
  const changeReqs = changes.length ? await db.select({ id: requests.id, ref: requests.ref, status: requests.status }).from(requests).where(inArray(requests.id, changes.map((c) => c.requestId))) : [];
  const [renewals, interestPayments, notices] = await Promise.all([
    db.select().from(pledgeRenewals).where(eq(pledgeRenewals.pledgeId, p.id)).orderBy(asc(pledgeRenewals.recordedAt)),
    db.select().from(pledgeInterestPayments).where(eq(pledgeInterestPayments.pledgeId, p.id)).orderBy(asc(pledgeInterestPayments.recordedAt)),
    db.select().from(pledgeNotices).where(eq(pledgeNotices.pledgeId, p.id)).orderBy(desc(pledgeNotices.recordedAt)),
  ]);
  const interestPaid = interestPayments.filter((x) => x.confirmedBy).reduce((sum, x) => sum + x.amountPaise, 0n);
  const ids = [p.proposedBy, p.receiptRecordedBy, p.receiptConfirmedBy, p.moneyInBy, p.releasePaidBy, p.releaseConfirmedBy, p.gapAcceptedBy, p.cancelledBy, p.duePlanBy,
    ...renewals.flatMap((x) => [x.recordedBy, x.confirmedBy]), ...interestPayments.flatMap((x) => [x.recordedBy, x.confirmedBy]),
    ...notices.flatMap((x) => [x.recordedBy, x.chosenBy, x.resolvedBy]), ...changes.flatMap((x) => [x.raisedBy, x.paidBy, x.confirmedBy, x.cancelledBy]),
    ...complaints.flatMap((x) => [x.raisedBy, x.letterApprovedBy, x.sentBy, x.resolvedBy])].filter((x): x is string => !!x);
  const names = Object.fromEntries(people.filter((s) => ids.includes(s.id)).map((s) => [s.id, s.name]));
  const accrued = evs.filter((e) => e.e.kind === 'INTEREST_ACCRUED').reduce((s, e) => s + (e.e.amountPaise ?? 0n), 0n);
  const live = p.moneyInDate && !p.releaseTransactionId;
  return {
    pledge: p,
    member: { id: m!.id, ref: m!.ref, name: m!.fullName },
    institution: { id: ib!.i.id, name: ib!.i.name, branchName: ib!.b.name, type: ib!.i.type },
    lots: lots.map((l) => ({
      lotId: l.pl.lotId, lotNo: l.lotNo, grossMg: l.pl.grossMg, netMg: l.pl.netMg, customerName: l.customer, loanId: l.pl.loanId, subHead: l.subHead,
      deliveredAt: l.pl.deliveredAt, returnedAt: l.pl.returnedAt, open: l.pl.open, location: l.location, holderStaffId: l.holder, freed: l.pl.releaseChangeId !== null,
      pendingHandover: pending.find((h) => h.lotId === l.pl.lotId) ?? null,
    })),
    events: evs.map((e) => ({ kind: e.e.kind, onDate: e.e.onDate, amountPaise: e.e.amountPaise, cumulativePaise: e.e.cumulativePaise, note: e.e.note, by: e.by })),
    request: reqs.find((r) => r.id === p.requestId) ?? null,
    releaseRequest: reqs.find((r) => r.id === p.releaseRequestId) ?? null,
    accruedPaise: accrued,
    owedTodayPaise: live && ct ? maxBig(owedWith(ct, istToday()) - interestPaid, 0n) : null,
    principalPaise: ct?.principalPaise ?? null,
    changes: changes.map((c) => ({ ...c, request: changeReqs.find((r) => r.id === c.requestId) ?? null })),
    complaints,
    renewals, interestPayments, notices, interestPaidPaise: interestPaid,
    workingDueDate: p.dueDate ? pledgeWorkingDueDate(p.dueDate, await holidaySet(db, p.dueDate)) : null,
    lapsed: lapsed(p),
    needsMd: needsGapAcceptance(p) && !p.gapAcceptedBy,
    people: names,
    bankAccounts: accts,
    staff: people.filter((s) => s.id !== actor.staffId),
  };
}

export interface PledgeFormOptions {
  members: { id: string; ref: string; name: string; headroomPaise: bigint }[];
  institutionBranches: { id: string; label: string; ratePct: string; method: string; tenures: number[]; minPaise: bigint; maxPaise: bigint | null }[];
  lots: { id: string; lotNo: string; branchName: string; netMg: number; grossMg: number; owner: 'LOAN' | 'STOCK'; customerName: string | null; subHead: string | null }[];
}

/** pledges.manage — what the new-pledge form offers: active members, approved institution branches with a card in force, gold in MMGC's hands. */
export async function pledgeFormOptions(db: DbOrTx, actor: Actor): Promise<PledgeFormOptions> {
  assertCan(actor, 'pledges.manage');
  const today = istToday();
  const ms = (await db.select().from(ipmMembers).where(eq(ipmMembers.status, 'ACTIVE')).orderBy(asc(ipmMembers.ref))).filter((m) => can(actor, 'pledges.manage', { branchId: m.branchId }));
  const members = [];
  for (const m of ms) members.push({ id: m.id, ref: m.ref, name: m.fullName, headroomPaise: (await memberHeadroom(db, m.id, null)).totalPaise });
  const ibs = await db.select({ b: institutionBranches, i: institutions }).from(institutionBranches).innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId))
    .where(eq(institutions.status, 'ACTIVE')).orderBy(asc(institutions.name), asc(institutionBranches.name));
  const institutionBranchesOut = [];
  for (const x of ibs) {
    const c = await rateCardInForce(db, x.b.id, today);
    if (!c) continue;
    institutionBranchesOut.push({
      id: x.b.id, label: `${x.i.name} · ${x.b.name}`, ratePct: (c.terms.interest.rateBpsPerYear / 100).toFixed(2), method: c.terms.interest.method, tenures: c.terms.tenuresDays,
      minPaise: BigInt(c.terms.minPerPledgePaise), maxPaise: c.terms.maxPerPledgePaise === null ? null : BigInt(c.terms.maxPerPledgePaise),
    });
  }
  const lots = await db.execute(sql`
    SELECT g.id, g.lot_no, b.name AS branch_name, g.reference_net_mg, g.reference_gross_mg, g.owner_kind, c.full_name, l.sub_head, g.branch_id
      FROM gold_lots g JOIN branches b ON b.id = g.branch_id
      LEFT JOIN loans l ON l.gold_lot_id = g.id AND l.status = 'OPEN'
      LEFT JOIN customers c ON c.id = l.customer_id
     WHERE NOT g.frozen AND g.location::text IN ('COUNTER', 'LOCKER', 'STAFF')
       AND ((g.owner_kind = 'LOAN' AND g.status = 'UNDER_LOAN' AND l.id IS NOT NULL) OR (g.owner_kind = 'STOCK' AND g.status::text NOT IN ('RELEASED', 'PLEDGED_OUT')))
       AND NOT EXISTS (SELECT 1 FROM pledge_lots pl WHERE pl.lot_id = g.id AND pl.open)
     ORDER BY b.name, g.lot_no LIMIT 300`);
  type L = { id: string; lot_no: string; branch_name: string; reference_net_mg: number; reference_gross_mg: number; owner_kind: 'LOAN' | 'STOCK'; full_name: string | null; sub_head: string | null; branch_id: string };
  return {
    members, institutionBranches: institutionBranchesOut,
    lots: (lots.rows as L[]).filter((l) => can(actor, 'pledges.manage', { branchId: l.branch_id })).map((l) => ({
      id: l.id, lotNo: l.lot_no, branchName: l.branch_name, netMg: Number(l.reference_net_mg), grossMg: Number(l.reference_gross_mg), owner: l.owner_kind, customerName: l.full_name, subHead: l.sub_head,
    })),
  };
}

registerReleaseGate(pledgeReleaseGate);
registerPledgeCustodyRecorder(recordPledgeCustody);
registerPledgedLotClosingHook(releaseForClosing);

// ================================================================================================================ B2
// Stage 7 · B2: the due-date plan and watch (DV 7.125–7.131), interest paid while a pledge runs, renewals (DV 7.128),
// the institution's notices and margin calls (DV 7.132–7.135), lapsed approvals (DV 7.096), gold not back in time.

const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);
const DUE_ITEM_KINDS = ['funding.pledgeDueSoon', 'funding.pledgeDuePlanNeeded', 'funding.pledgeOverdue'] as const;

/** Closes this pledge's open items of these kinds (their condition cleared). */
async function closePledgeItems(tx: DbOrTx, pledgeId: string, kinds: readonly string[], doneBy: string | null): Promise<void> {
  await tx.update(actionItems).set({ doneAt: sql`now()`, doneBy })
    .where(and(eq(actionItems.entityType, 'pledge'), eq(actionItems.entityId, pledgeId), inArray(actionItems.kind, [...kinds] as never), isNull(actionItems.doneAt)));
}

/** Sundays and holidays (the Stage 6 calendar) in the month before a date — enough to find the working day before. */
async function holidaySet(db: DbOrTx, to: string): Promise<Set<string>> {
  const rows = await db.select({ d: holidays.date }).from(holidays).where(and(gte(holidays.date, addDays(to, -31)), lte(holidays.date, to)));
  return new Set(rows.map((r) => r.d));
}

/** Interest paid while the pledge ran that cleared what was owed (confirmed payments). */
async function interestPaidToPayable(tx: DbOrTx, pledgeId: string): Promise<bigint> {
  const [r] = await tx.select({ s: sql<string>`coalesce(sum(${pledgeInterestPayments.toPayablePaise}), 0)` }).from(pledgeInterestPayments)
    .where(and(eq(pledgeInterestPayments.pledgeId, pledgeId), isNotNull(pledgeInterestPayments.confirmedBy)));
  return BigInt(r!.s);
}

const pledgeFileOf = (pledgeId: string, key: string, field: string, what: string) => {
  const m = PLEDGE_FILE_KEY.exec(key);
  if (!m || m[1] !== pledgeId) throw new ValidationError(`Upload the ${what} again.`, { [field]: `Upload the ${what}` });
  return key;
};

// ------------------------------------------------------------------------------------------------------------ due plan

/** pledges.manage — DV 7.127: the Banker marks what happens at the due date (renew or release). */
export async function setPledgeDuePlan(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ pledgeId: uuid, plan: z.enum(PLEDGE_DUE_PLANS, 'Choose renew or release'), note: z.string().trim().max(500).nullable().default(null) }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (p.status !== 'ACTIVE') throw new ConflictError('Only an active pledge has a due-date plan.');
    await tx.update(pledges).set({ duePlan: inp.plan, duePlanBy: actor.staffId, duePlanAt: new Date(), version: p.version + 1 }).where(eq(pledges.id, p.id));
    await event(tx, actor, p.id, 'DUE_PLAN', istToday(), { note: inp.note ? `${inp.plan}: ${inp.note}` : inp.plan });
    await closePledgeItems(tx, p.id, ['funding.pledgeDuePlanNeeded'], actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.due_plan', entityType: 'pledge', entityId: p.id, after: { plan: inp.plan }, ip: actor.ip });
    return { pledgeId: p.id };
  });
}

// ------------------------------------------------------------------------------------------------------- interest paid

const interestPaymentSchema = z.object({
  pledgeId: uuid, paidOn: isoDate, amountPaise: positivePaise, fromAccountId: uuid, paymentRef: z.string().trim().min(3, 'The bank reference').max(60), slipFileKey: z.string(),
}).strict();

/** pledges.money — interest paid to the institution while the pledge runs (bank reference and slip); a second person confirms. */
export async function recordPledgeInterestPayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ paymentId: string }> {
  assertCan(actor, 'pledges.money');
  const inp = parseInput(interestPaymentSchema, input);
  if (inp.paidOn > istToday()) throw new ValidationError('Not a future date.', { paidOn: 'Not in the future' });
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.money');
    if (!(p.status === 'ACTIVE' || (p.status === 'RELEASING' && !p.releasePaidBy)) || !p.moneyInDate) throw new ConflictError('Interest is paid on a running pledge.');
    if (inp.paidOn < p.moneyInDate) throw new ValidationError('Not before the money came in.', { paidOn: 'On or after the money-in date' });
    await bankAccountCode(tx, inp.fromAccountId);
    const [open] = await tx.select({ id: pledgeInterestPayments.id }).from(pledgeInterestPayments).where(and(eq(pledgeInterestPayments.pledgeId, p.id), isNull(pledgeInterestPayments.confirmedBy)));
    if (open) throw new ConflictError('An interest payment on this pledge is already waiting to be confirmed.');
    const [row] = await tx.insert(pledgeInterestPayments).values({
      pledgeId: p.id, paidOn: inp.paidOn, amountPaise: BigInt(inp.amountPaise), fromAccountId: inp.fromAccountId, paymentRef: inp.paymentRef,
      slipFileKey: pledgeFileOf(p.id, inp.slipFileKey, 'slipFileKey', 'payment slip'), recordedBy: actor.staffId,
    }).returning({ id: pledgeInterestPayments.id });
    await createActionItem(tx, item(p, 'funding.pledgeInterestToConfirm', 'ACCOUNTS'));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.interest_paid', entityType: 'pledge', entityId: p.id, after: { paymentId: row!.id, amountPaise: inp.amountPaise, paidOn: inp.paidOn }, ip: actor.ip });
    return { paymentId: row!.id };
  });
}

/**
 * pledges.money — another person confirms the interest payment from the bank statement. Interest is accrued to the day
 * paid first; the payment clears what is owed (Dr interest payable) and any more the institution charged is a pledge
 * charge (Dr PLEDGE_CHARGES); Cr the bank. Ledger PLEDGE_INTEREST_PAYMENT, one per payment.
 */
export async function confirmPledgeInterestPayment(db: DbOrTx, actor: Actor, input: unknown): Promise<{ transactionId: string }> {
  assertCan(actor, 'pledges.money');
  const inp = parseInput(z.object({ pledgeId: uuid }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.money');
    const [pay] = await tx.select().from(pledgeInterestPayments).where(and(eq(pledgeInterestPayments.pledgeId, p.id), isNull(pledgeInterestPayments.confirmedBy))).for('update');
    if (!pay) throw new ConflictError('No interest payment on this pledge is waiting to be confirmed.');
    assertDifferentPeople(pay.recordedBy, actor.staffId, 'record and confirm the same interest payment');
    await accrueOne(tx, p, pay.paidOn);
    const outstanding = maxBig((await accruedSoFar(tx, p.id)) - (await interestPaidToPayable(tx, p.id)), 0n);
    const toPayable = pay.amountPaise < outstanding ? pay.amountPaise : outstanding;
    const extra = pay.amountPaise - toPayable;
    const [bank] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, pay.fromAccountId));
    const entries: { accountCode: string; side: 'DR' | 'CR'; amountPaise: bigint }[] = [];
    if (toPayable > 0n) entries.push({ accountCode: `PLEDGE_INTEREST_PAYABLE:${p.ref}`, side: 'DR', amountPaise: toPayable });
    if (extra > 0n) {
      await ensureAccount(tx, { code: 'PLEDGE_CHARGES', name: 'Pledge charges deducted by institutions', type: 'EXPENSE', kind: 'OTHER' });
      entries.push({ accountCode: 'PLEDGE_CHARGES', side: 'DR', amountPaise: extra });
    }
    entries.push({ accountCode: bank!.code, side: 'CR', amountPaise: pay.amountPaise });
    const t = await post(tx, actor, {
      kind: 'PLEDGE_INTEREST_PAYMENT', businessDate: pay.paidOn, branchId: p.branchId, source: { type: 'pledge_interest_payment', id: pay.id },
      narration: `Interest paid on pledge ${p.ref} (${pay.paymentRef})`, entries,
    });
    await tx.update(pledgeInterestPayments).set({ confirmedBy: actor.staffId, confirmedAt: new Date(), toPayablePaise: toPayable, extraPaise: extra, transactionId: t.transactionId })
      .where(eq(pledgeInterestPayments.id, pay.id));
    await event(tx, actor, p.id, 'INTEREST_PAID', pay.paidOn, { amountPaise: pay.amountPaise, note: pay.paymentRef });
    await completeActionItemsByDedupeKey(tx, `funding.pledgeInterestToConfirm:${p.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.interest_confirmed', entityType: 'pledge', entityId: p.id, after: { paymentId: pay.id, transactionId: t.transactionId, toPayablePaise: String(toPayable), extraPaise: String(extra) }, ip: actor.ip });
    return { transactionId: t.transactionId };
  });
}

// ------------------------------------------------------------------------------------------------------------ renewal

const renewalSchema = z.object({
  pledgeId: uuid, newDueDate: isoDate, newInstitutionPledgeNo: z.string().trim().max(60).nullable().default(null), receiptFileKey: z.string(),
  note: z.string().trim().max(500).nullable().default(null),
  /** B2c: the approved amount change this renewal carries (DV 7.130). */
  changeId: uuid.nullable().default(null),
}).strict();

/**
 * pledges.manage — DV 7.128: a renewal keeps the same pledge with a new due date (and the institution's new number, if it
 * gave one), with the renewal receipt; Accounts confirms it. A changed amount (DV 7.130) needs the full pledge approval —
 * release and propose again until that flow is built.
 */
export async function recordPledgeRenewal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ renewalId: string }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(renewalSchema, input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (p.status !== 'ACTIVE' || !p.dueDate) throw new ConflictError('Only an active pledge is renewed.');
    if (inp.newDueDate <= p.dueDate) throw new ValidationError('The new due date must be after the current one.', { newDueDate: `After ${p.dueDate}` });
    const [open] = await tx.select({ id: pledgeRenewals.id }).from(pledgeRenewals).where(and(eq(pledgeRenewals.pledgeId, p.id), isNull(pledgeRenewals.confirmedBy)));
    if (open) throw new ConflictError('A renewal of this pledge is already waiting to be confirmed.');
    if (inp.changeId) {
      const [c] = await tx.select({ c: pledgeChanges, status: requests.status }).from(pledgeChanges).innerJoin(requests, eq(requests.id, pledgeChanges.requestId))
        .where(and(eq(pledgeChanges.id, inp.changeId), eq(pledgeChanges.pledgeId, p.id)));
      if (!c || c.c.kind !== 'AMOUNT_CHANGE' || c.c.confirmedAt || c.c.cancelledAt) throw new ValidationError('Choose the amount change approved for this renewal.', { changeId: 'Choose the approved change' });
      if (c.status !== 'COMPLETED') throw new ValidationError('The amount change is not approved yet.', { changeId: 'Wait for the approval' });
      await closeToCompleteItem(tx, c.c.requestId, actor.staffId);
    }
    const [row] = await tx.insert(pledgeRenewals).values({
      changeId: inp.changeId,
      pledgeId: p.id, oldDueDate: p.dueDate, newDueDate: inp.newDueDate, oldInstitutionPledgeNo: p.institutionPledgeNo, newInstitutionPledgeNo: inp.newInstitutionPledgeNo,
      receiptFileKey: pledgeFileOf(p.id, inp.receiptFileKey, 'receiptFileKey', 'renewal receipt'), note: inp.note, recordedBy: actor.staffId,
    }).returning({ id: pledgeRenewals.id });
    await createActionItem(tx, item(p, 'funding.pledgeRenewalToConfirm', 'ACCOUNTS', { date: inp.newDueDate }));
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.renewal_recorded', entityType: 'pledge', entityId: p.id, after: { renewalId: row!.id, newDueDate: inp.newDueDate }, ip: actor.ip });
    return { renewalId: row!.id };
  });
}

/** pledges.receipt.confirm — Accounts (≠ the Banker) checks the renewal receipt; the pledge's due date moves (DB-checked). */
export async function confirmPledgeRenewal(db: DbOrTx, actor: Actor, input: unknown): Promise<{ dueDate: string }> {
  assertCan(actor, 'pledges.receipt.confirm');
  // B2c: a renewal carrying an amount change also says when and through which bank account the money moved.
  const inp = parseInput(z.object({ pledgeId: uuid, moneyDate: isoDate.nullable().default(null), accountId: uuid.nullable().default(null), paymentRef: z.string().trim().max(60).nullable().default(null) }).strict(), input);
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.receipt.confirm');
    const [r] = await tx.select().from(pledgeRenewals).where(and(eq(pledgeRenewals.pledgeId, p.id), isNull(pledgeRenewals.confirmedBy))).for('update');
    if (!r || p.status !== 'ACTIVE' || p.dueDate !== r.oldDueDate) throw new ConflictError('No renewal of this pledge is waiting to be confirmed.');
    assertDifferentPeople(r.recordedBy, actor.staffId, 'record and confirm the same renewal');
    await tx.update(pledgeRenewals).set({ confirmedBy: actor.staffId, confirmedAt: sql`now()` }).where(eq(pledgeRenewals.id, r.id));
    await tx.update(pledges).set({
      dueDate: r.newDueDate, institutionPledgeNo: r.newInstitutionPledgeNo ?? p.institutionPledgeNo, duePlan: null, duePlanBy: null, duePlanAt: null, version: p.version + 1,
    }).where(eq(pledges.id, p.id));
    await event(tx, actor, p.id, 'RENEWED', istToday(), { note: `${r.oldDueDate} → ${r.newDueDate}` });
    if (r.changeId) {
      if (!inp.moneyDate || !inp.accountId) throw new ValidationError('The amount changed: say when the money moved and through which bank account.', { accountId: 'Choose the bank account' });
      const [c] = await tx.select().from(pledgeChanges).where(eq(pledgeChanges.id, r.changeId)).for('update');
      await confirmPrincipalChangeInTx(tx, actor, p, c!, { effectiveDate: inp.moneyDate, accountId: inp.accountId, paymentRef: inp.paymentRef });
    }
    await completeActionItemsByDedupeKey(tx, `funding.pledgeRenewalToConfirm:${p.id}`, actor.staffId);
    await closePledgeItems(tx, p.id, DUE_ITEM_KINDS, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.renewed', entityType: 'pledge', entityId: p.id, before: { dueDate: r.oldDueDate }, after: { dueDate: r.newDueDate }, ip: actor.ip });
    return { dueDate: r.newDueDate };
  });
}

// ------------------------------------------------------------------------------------------- B2c principal changes

/**
 * Confirms a principal change in the caller's transaction (the pledge and the change locked; its request approved): accrues
 * to the effective day on the old terms, carries what is owed to that day, posts PLEDGE_PRINCIPAL_CHANGE (more borrowed:
 * Dr bank, Cr the pledge loan; repaid: Dr the pledge loan, Cr bank) and records the change. Interest then runs on the new
 * amount from that day. (Back-dated: accrual already posted for later days is not reversed; it is absorbed as interest
 * catches up.)
 */
export async function confirmPrincipalChangeInTx(
  tx: DbOrTx, actor: Actor, p: PledgeRow, c: typeof pledgeChanges.$inferSelect, i: { effectiveDate: string; accountId: string; paymentRef: string | null },
): Promise<{ transactionId: string }> {
  if (c.confirmedAt || c.cancelledAt) throw new ConflictError('This change was already decided.');
  const [rq] = await tx.select({ status: requests.status, withdrawnAt: requests.withdrawnAt }).from(requests).where(eq(requests.id, c.requestId));
  if (!rq || rq.status !== 'COMPLETED' || rq.withdrawnAt) throw new ValidationError('The change is not approved yet.');
  if (i.effectiveDate > istToday()) throw new ValidationError('Not a future date.', { moneyDate: 'Not in the future' });
  const before = await currentTerms(tx, p);
  if (i.effectiveDate < before.terms.startDate) throw new ValidationError(`Not before ${before.terms.startDate}.`, { moneyDate: `On or after ${before.terms.startDate}` });
  if (before.principalPaise !== c.oldPrincipalPaise) throw new ConflictError('The amount borrowed changed since this was raised. Cancel it and raise it again.');
  await accrueOne(tx, p, i.effectiveDate);
  const carried = owedWith(before, i.effectiveDate);
  const bank = await bankAccountCode(tx, i.accountId);
  const delta = c.newPrincipalPaise - c.oldPrincipalPaise;
  const loan = `PLEDGE_LOAN:${p.ref}`;
  const t = await post(tx, actor, {
    kind: 'PLEDGE_PRINCIPAL_CHANGE', businessDate: i.effectiveDate, branchId: p.branchId, source: { type: 'pledge_change', id: c.id },
    narration: c.kind === 'PART_RELEASE' ? `Pledge ${p.ref}: part repaid to release some gold` : `Pledge ${p.ref}: amount changed at renewal`,
    entries: delta > 0n
      ? [{ accountCode: bank.code, side: 'DR', amountPaise: delta }, { accountCode: loan, side: 'CR', amountPaise: delta }]
      : [{ accountCode: loan, side: 'DR', amountPaise: -delta }, { accountCode: bank.code, side: 'CR', amountPaise: -delta }],
  });
  await tx.update(pledgeChanges).set({
    effectiveDate: i.effectiveDate, accountId: bank.id, paymentRef: c.paymentRef ?? i.paymentRef, confirmedBy: actor.staffId, confirmedAt: sql`now()`,
    carriedInterestPaise: carried, transactionId: t.transactionId,
  }).where(eq(pledgeChanges.id, c.id));
  await event(tx, actor, p.id, c.kind === 'PART_RELEASE' ? 'PART_RELEASED' : 'AMOUNT_CHANGED', i.effectiveDate, { amountPaise: c.newPrincipalPaise, note: `${String(c.oldPrincipalPaise)} → ${String(c.newPrincipalPaise)} paise` });
  await recordAudit(tx, {
    actorStaffId: actor.staffId, action: c.kind === 'PART_RELEASE' ? 'pledge.part_release_confirmed' : 'pledge.amount_changed', entityType: 'pledge', entityId: p.id,
    before: { principalPaise: String(c.oldPrincipalPaise) }, after: { principalPaise: String(c.newPrincipalPaise), carriedInterestPaise: String(carried), transactionId: t.transactionId }, ip: actor.ip,
  });
  return { transactionId: t.transactionId };
}

export { accrueOne as accruePledgeTo, interestPaidToPayable as pledgeInterestPaid, bankAccountCode as pledgeBankAccount, event as pledgeEvent, item as pledgeItem, lockPledge };

// ------------------------------------------------------------------------------------------- notices and margin calls

const noticeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('NOTICE'), pledgeId: uuid, receivedOn: isoDate, photoFileKey: z.string(), summary: z.string().trim().min(3, 'Say what the notice says').max(1000) }).strict(),
  z.object({
    kind: z.literal('MARGIN_CALL'), pledgeId: uuid, receivedOn: isoDate, photoFileKey: z.string(), summary: z.string().trim().min(3, 'Say what the institution asks').max(1000),
    institutionDeadline: isoDate.nullable().default(null), shortfallPaise: positivePaise,
    options: z.array(z.object({ option: z.enum(MARGIN_CALL_OPTIONS), costPaise: paise, note: z.string().trim().max(300).nullable().default(null) }).strict())
      .min(1, 'List at least one way to meet it, with its cost').max(4),
  }).strict(),
]);

/**
 * pledges.manage — DV 7.132: the member forwards the institution's notice (auction / demand) as a photo the same day; the
 * Banker records it and the MDs are told. DV 7.134 / 7.135: a margin call carries the shortfall, the ways to meet it
 * with their costs, and MMGC's deadline (pledging.reminders.marginCallDays, or the institution's if sooner).
 */
export async function recordInstitutionNotice(db: DbOrTx, actor: Actor, input: unknown): Promise<{ noticeId: string; deadline: string | null }> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(noticeSchema, input);
  if (inp.receivedOn > istToday()) throw new ValidationError('Not a future date.', { receivedOn: 'Not in the future' });
  const reminders = await getSetting(db, 'pledging.reminders');
  return db.transaction(async (tx) => {
    const p = await lockPledge(tx, actor, inp.pledgeId, 'pledges.manage');
    if (!(['DELIVERING', 'ACTIVE', 'RELEASING'] as PledgeStatus[]).includes(p.status)) throw new ConflictError('This pledge\'s gold is not with the institution.');
    const margin = inp.kind === 'MARGIN_CALL' ? inp : null;
    if (margin && new Set(margin.options.map((o) => o.option)).size !== margin.options.length) throw new ValidationError('List each way only once.');
    const deadline = margin ? marginCallDeadline(inp.receivedOn, margin.institutionDeadline, reminders) : null;
    const [row] = await tx.insert(pledgeNotices).values({
      pledgeId: p.id, kind: inp.kind, receivedOn: inp.receivedOn, photoFileKey: pledgeFileOf(p.id, inp.photoFileKey, 'photoFileKey', 'notice photo'), summary: inp.summary,
      institutionDeadline: margin?.institutionDeadline ?? null, deadline, shortfallPaise: margin ? BigInt(margin.shortfallPaise) : null,
      options: margin ? margin.options : null, recordedBy: actor.staffId,
    }).returning({ id: pledgeNotices.id });
    await event(tx, actor, p.id, inp.kind, inp.receivedOn, { amountPaise: margin ? BigInt(margin.shortfallPaise) : undefined, note: inp.summary });
    const kind = margin ? 'funding.pledgeMarginCallToDecide' : 'funding.pledgeNotice';
    await createActionItem(tx, { ...item(p, kind, 'MD', deadline ? { date: deadline } : {}), dedupeKey: `${kind}:${row!.id}` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: margin ? 'pledge.margin_call' : 'pledge.notice', entityType: 'pledge', entityId: p.id, after: { noticeId: row!.id, receivedOn: inp.receivedOn, deadline }, ip: actor.ip });
    return { noticeId: row!.id, deadline };
  });
}

async function lockNotice(tx: DbOrTx, actor: Actor, noticeId: string, permission: Parameters<typeof can>[1]) {
  if (!uuid.safeParse(noticeId).success) throw new NotFoundError('This notice was not found.');
  const [n] = await tx.select().from(pledgeNotices).where(eq(pledgeNotices.id, noticeId)).for('update');
  if (!n) throw new NotFoundError('This notice was not found.');
  const p = await lockPledge(tx, actor, n.pledgeId, permission);
  return { n, p };
}

/** pledges.notice.decide — DV 7.134: an MD chooses how to meet the margin call, from the options with their costs. */
export async function decideMarginCall(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.notice.decide');
  const inp = parseInput(z.object({ noticeId: uuid, option: z.enum(MARGIN_CALL_OPTIONS, 'Choose one of the ways'), reason: z.string().trim().min(3, 'Say why').max(500) }).strict(), input);
  await db.transaction(async (tx) => {
    const { n, p } = await lockNotice(tx, actor, inp.noticeId, 'pledges.notice.decide');
    if (n.kind !== 'MARGIN_CALL' || n.status !== 'OPEN') throw new ConflictError('This margin call is not waiting for a decision.');
    if (!((n.options ?? []) as { option: string }[]).some((o) => o.option === inp.option)) throw new ValidationError('Choose one of the ways listed.', { option: 'Choose a listed way' });
    await tx.update(pledgeNotices).set({ status: 'DECIDED', chosenOption: inp.option, chosenBy: actor.staffId, chosenAt: new Date(), choiceReason: inp.reason }).where(eq(pledgeNotices.id, n.id));
    await completeActionItemsByDedupeKey(tx, `funding.pledgeMarginCallToDecide:${n.id}`, actor.staffId);
    await createActionItem(tx, { ...item(p, 'funding.pledgeMarginCallToResolve', 'BANKER', { date: n.deadline }), dedupeKey: `funding.pledgeMarginCallToResolve:${n.id}` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.margin_call_decided', entityType: 'pledge', entityId: p.id, after: { noticeId: n.id, option: inp.option }, ip: actor.ip });
  });
}

/** pledges.manage — the Banker closes a notice (or a decided margin call) with what was done. */
export async function resolvePledgeNotice(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.manage');
  const inp = parseInput(z.object({ noticeId: uuid, resolution: z.string().trim().min(3, 'Say what was done').max(1000) }).strict(), input);
  await db.transaction(async (tx) => {
    const { n, p } = await lockNotice(tx, actor, inp.noticeId, 'pledges.manage');
    if (n.status === 'RESOLVED') throw new ConflictError('This notice is already closed.');
    if (n.kind === 'MARGIN_CALL' && n.status !== 'DECIDED') throw new ConflictError('An MD chooses how to meet the margin call first.');
    await tx.update(pledgeNotices).set({ status: 'RESOLVED', resolvedBy: actor.staffId, resolvedAt: new Date(), resolution: inp.resolution }).where(eq(pledgeNotices.id, n.id));
    await completeActionItemsByDedupeKey(tx, `funding.pledgeMarginCallToResolve:${n.id}`, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.notice_resolved', entityType: 'pledge', entityId: p.id, after: { noticeId: n.id }, ip: actor.ip });
  });
}

// ------------------------------------------------------------------------------------------------------------- the watch

/**
 * Worker (hourly): DV 7.125 reminders before the working due date (Banker / OH / MDs; Sundays and holidays move it to the
 * working day before — DV 7.126), the Banker's plan (DV 7.127), MDs alerted while overdue (DV 7.131); approvals that lapsed
 * undelivered (DV 7.096) to the Banker; gold collected back but not in the locker by pledging.carriers.backInLockerBy to
 * the OH. Items close when their condition clears. Idempotent (dedupe keys).
 */
export async function runPledgeDueWatch(db: DbOrTx, now: Date = new Date()): Promise<{ reminders: number; overdue: number; lapsed: number; notBack: number }> {
  const today = istToday(now);
  const r = await getSetting(db, 'pledging.reminders');
  const out = { reminders: 0, overdue: 0, lapsed: 0, notBack: 0 };
  // Conditions cleared: due items of pledges no longer ACTIVE, lapsed items of pledges no longer APPROVED.
  await db.execute(sql`UPDATE action_items a SET done_at = now() FROM pledges p
    WHERE a.entity_type = 'pledge' AND a.entity_id = p.id::text AND a.done_at IS NULL
      AND ((a.kind IN ('funding.pledgeDueSoon', 'funding.pledgeDuePlanNeeded', 'funding.pledgeOverdue') AND p.status <> 'ACTIVE')
        OR (a.kind = 'funding.pledgeLapsed' AND p.status <> 'APPROVED'))`);
  const active = await db.select().from(pledges).where(and(eq(pledges.status, 'ACTIVE'), isNotNull(pledges.dueDate)));
  const hol = await holidaySet(db, addDays(today, Math.max(r.bankerDays, r.planDays) + 1));
  for (const p of active) {
    const working = pledgeWorkingDueDate(p.dueDate!, hol);
    const stage = pledgeDueStage(working, today, r);
    const daysLeft = Math.round((Date.parse(`${working}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    if (stage === 'OVERDUE') {
      if (await createActionItem(db, { ...item(p, 'funding.pledgeOverdue', 'MD', { date: working }), dedupeKey: `funding.pledgeOverdue:${p.id}:${p.dueDate}` })) out.overdue++;
      continue;
    }
    const levels = stage === null ? [] : stage === 'BANKER' ? ['BANKER'] as const : stage === 'OH' ? ['BANKER', 'OH'] as const : ['BANKER', 'OH', 'MD'] as const;
    for (const role of levels) {
      if (await createActionItem(db, { ...item(p, 'funding.pledgeDueSoon', role, { date: working }), dedupeKey: `funding.pledgeDueSoon:${p.id}:${role}:${p.dueDate}` })) out.reminders++;
    }
    if (daysLeft <= r.planDays && !p.duePlan) {
      await createActionItem(db, { ...item(p, 'funding.pledgeDuePlanNeeded', 'BANKER', { date: working }), dedupeKey: `funding.pledgeDuePlanNeeded:${p.id}:${p.dueDate}` });
    }
  }
  for (const p of await db.select().from(pledges).where(eq(pledges.status, 'APPROVED'))) {
    if (lapsed(p, now) && await createActionItem(db, item(p, 'funding.pledgeLapsed', 'BANKER'))) out.lapsed++;
  }
  // Gold back from an institution (PLEDGE_RETURN) still with its carrier after the set time (the day it came back) or a later day.
  const carriers = await getRequiredSetting(db, 'pledging.carriers').catch((e) => { if (e instanceof SettingNotSetError) return null; throw e; });
  if (carriers) {
    const nowTime = new Date(now.getTime() + 330 * 60_000).toISOString().slice(11, 16);
    const back = await db.select({ pl: pledgeLots, p: pledges, location: goldLots.location, lotNo: goldLots.lotNo }).from(pledgeLots)
      .innerJoin(pledges, eq(pledges.id, pledgeLots.pledgeId)).innerJoin(goldLots, eq(goldLots.id, pledgeLots.lotId))
      .where(and(isNotNull(pledgeLots.returnedAt), gte(pledgeLots.returnedAt, new Date(now.getTime() - 7 * 86_400_000))));
    for (const b of back) {
      const key = `funding.pledgeGoldNotBack:${b.pl.lotId}:${b.pl.returnHandoverId}`;
      if (b.location !== 'STAFF') { await completeActionItemsByDedupeKey(db, key); continue; }
      const day = istToday(b.pl.returnedAt!);
      if (day < today || nowTime >= carriers.backInLockerBy) {
        if (await createActionItem(db, { ...item(b.p, 'funding.pledgeGoldNotBack', 'OH', { lotNo: b.lotNo, time: carriers.backInLockerBy }), dedupeKey: key })) out.notBack++;
      }
    }
  }
  return out;
}
