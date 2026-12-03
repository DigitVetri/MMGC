// Stage 7 · B2b — opening pledges (DV 7.356–7.360): pledges running at go-live. The Banker lists each one from the old
// register with the institution's statement (the statement wins — DV 7.357: its amount, rate, dates and weights are what
// is recorded; anything that differed from the old register is written down) → Accounts confirms it (another person) →
// the OH signs the differences, if any → an MD signs it off (a third person). Sign-off makes, in one transaction:
//   · the pledge (same id as the opening; ACTIVE, `opening`, no PLEDGE request, terms from the statement);
//   · for each imported loan in it, its gold lot — already at the institution (location INSTITUTION, status PLEDGED_OUT),
//     its first custody event OPENING to the INSTITUTION weighed by the STATEMENT — and loans.gold_lot_id;
//   · the pledge's lots (delivered at go-live, no hand-over);
//   · the opening balances: Dr opening equity, Cr the pledge loan (the amount) and Cr interest payable (the interest the
//     statement shows as owed at go-live — recorded as accrued so far; the daily accrual carries on from there).
// The statement file is stored under the id the opening (and so the pledge) gets, so the receipt viewer works unchanged.
import { randomUUID } from 'node:crypto';
import {
  and, concerns, custodyEvents, customers, eq, goldLotOpenings, goldLots, inArray, institutionBranches, institutions, ipmMembers, isNull, loans, ne,
  pledgeEvents, pledgeLots, pledgeOpenings, pledges, sql, type DbOrTx, type Tx,
} from '@mmgc/db';
import { PLEDGE_INTEREST_METHODS, accountCode, pledgeDaysBetween, pledgeOpeningLineSchema, type PledgeOpeningLine, type PledgeOpeningStatus } from '@mmgc/domain';
import { weighingTolerance } from '@mmgc/custody';
import { ensureAccount, post } from '@mmgc/ledger';
import { nextGoldLotNo } from '@mmgc/lending';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, can, completeActionItemsByDedupeKey, createActionItem, getRequiredSetting, parseInput, recordAudit,
  type Actor,
} from '@mmgc/platform';
import { z } from 'zod';
import { PLEDGE_FILE_KEY, istToday, nextPledgeRef, pledgeAccounts } from './pledges';

const uuid = z.uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');
const paise = z.string().trim().regex(/^\d{1,15}$/, 'Whole paise');
const LIVE = ['REGISTERED', 'CONFIRMED'] as const;

const toConfirmKey = (id: string) => `funding.pledgeOpeningToConfirm:${id}`;
const differencesKey = (id: string) => `funding.pledgeOpeningDifferences:${id}`;
const signOffKey = (id: string) => `funding.pledgeOpeningToSignOff:${id}`;

export const registerPledgeOpeningSchema = z.object({
  openingId: uuid,
  memberId: uuid,
  institutionBranchId: uuid,
  institutionPledgeNo: z.string().trim().min(1, 'The institution\'s pledge number').max(60),
  receiptDate: isoDate,
  amountPaise: paise.refine((v) => BigInt(v) > 0n, 'More than ₹0'),
  rateBpsPerYear: z.number().int().min(1).max(10_000),
  interestMethod: z.enum(PLEDGE_INTEREST_METHODS),
  minimumDays: z.number().int().min(0).max(3650),
  dueDate: isoDate,
  goLiveDate: isoDate,
  accruedPaise: paise,
  statementFileKey: z.string(),
  lines: z.array(pledgeOpeningLineSchema).min(1, 'Add the loans whose gold is in this pledge').max(50),
  registerNote: z.string().trim().max(1000).nullable().default(null),
  /** What the old register said differently (the statement wins); empty = nothing differed. */
  differences: z.string().trim().max(2000).nullable().default(null),
}).strict();

export type PledgeOpeningSummary = {
  id: string; status: PledgeOpeningStatus; memberName: string; memberRef: string; institutionName: string; branchName: string; institutionPledgeNo: string;
  receiptDate: string; dueDate: string; goLiveDate: string; amountPaise: bigint; accruedPaise: bigint; rateBpsPerYear: number; interestMethod: string; minimumDays: number;
  differences: string | null; differencesSigned: boolean; registerNote: string | null; rejectReason: string | null;
  lines: { loanId: string; subHead: string; customerName: string; grossMg: number; netMg: number }[];
  registeredBy: string; confirmedBy: string | null; signedOffBy: string | null; pledgeRef: string | null; version: number;
};

/** The loans an opening pledge may hold: imported, gold, open, no lot yet, no live custody opening, no other live opening pledge. */
async function checkLoans(tx: DbOrTx, lines: PledgeOpeningLine[], exceptOpeningId: string | null, lock: boolean) {
  const ids = lines.map((l) => l.loanId);
  if (new Set(ids).size !== ids.length) throw new ValidationError('Put each loan on one line.', { lines: 'Each loan once' });
  const q = tx.select({ id: loans.id, subHead: loans.subHead, customerId: loans.customerId, source: loans.source, type: loans.type, status: loans.status,
    goldLotId: loans.goldLotId, concernId: loans.concernId, branchId: customers.branchId })
    .from(loans).innerJoin(customers, eq(customers.id, loans.customerId)).where(inArray(loans.id, ids));
  const rows = lock ? await q.for('update', { of: loans }) : await q;
  if (rows.length !== ids.length) throw new ValidationError('One of the loans was not found.', { lines: 'Choose the loans again' });
  for (const l of rows) {
    if (l.source !== 'IMPORT' || l.type !== 'GOLD') throw new ValidationError(`Loan ${l.subHead}: only imported gold loans (the old register) go in an opening pledge.`, { lines: l.subHead });
    if (l.status !== 'OPEN') throw new ValidationError(`Loan ${l.subHead} is not open.`, { lines: l.subHead });
    if (l.goldLotId) throw new ConflictError(`Loan ${l.subHead} already has its gold lot (its gold is with MMGC).`);
  }
  const [weighing] = await tx.select({ id: goldLotOpenings.id }).from(goldLotOpenings).where(and(inArray(goldLotOpenings.loanId, ids), ne(goldLotOpenings.status, 'REJECTED')));
  if (weighing) throw new ConflictError('The gold of one of these loans was registered as being with MMGC (Custody → Opening lots). Reject that first.');
  const others = await tx.select({ id: pledgeOpenings.id, lines: pledgeOpenings.lines }).from(pledgeOpenings).where(inArray(pledgeOpenings.status, [...LIVE]));
  for (const o of others) {
    if (o.id === exceptOpeningId) continue;
    if ((o.lines as PledgeOpeningLine[]).some((l) => ids.includes(l.loanId))) throw new ConflictError('One of these loans is already in another opening pledge waiting for its checks.');
  }
  const branches = new Set(rows.map((r) => r.branchId));
  if (branches.size !== 1) throw new ValidationError('An opening pledge holds the loans of one branch.', { lines: 'One branch' });
  return { rows, branchId: rows[0]!.branchId };
}

/** pledges.manage — the Banker lists a pledge running at go-live, with the institution's statement. */
export async function registerPledgeOpening(db: DbOrTx, actor: Actor, input: unknown): Promise<{ openingId: string }> {
  assertCan(actor, 'pledges.manage');
  const i = parseInput(registerPledgeOpeningSchema, input);
  const m = PLEDGE_FILE_KEY.exec(i.statementFileKey);
  if (!m || m[1] !== i.openingId) throw new ValidationError('Upload the institution\'s statement again.', { statementFileKey: 'Upload the statement' });
  if (i.dueDate <= i.receiptDate) throw new ValidationError('The due date is after the receipt date.', { dueDate: 'After the receipt date' });
  if (i.goLiveDate < i.receiptDate) throw new ValidationError('Go-live is on or after the receipt date.', { goLiveDate: 'On or after the receipt date' });
  if (i.receiptDate > istToday()) throw new ValidationError('Not a future date.', { receiptDate: 'Not in the future' });
  return db.transaction(async (tx) => {
    const [mem] = await tx.select({ status: ipmMembers.status }).from(ipmMembers).where(eq(ipmMembers.id, i.memberId));
    if (!mem || mem.status === 'PROPOSED') throw new ValidationError('Choose an IPM member who is set up.', { memberId: 'Choose the member' });
    const [ib] = await tx.select({ id: institutionBranches.id }).from(institutionBranches).where(eq(institutionBranches.id, i.institutionBranchId));
    if (!ib) throw new ValidationError('Choose the institution branch.', { institutionBranchId: 'Choose the branch' });
    const { branchId } = await checkLoans(tx, i.lines, null, true);
    if (!can(actor, 'pledges.manage', { branchId })) throw new NotFoundError('These loans were not found.');
    const [taken] = await tx.select({ id: pledgeOpenings.id }).from(pledgeOpenings).where(eq(pledgeOpenings.id, i.openingId));
    if (taken) throw new ConflictError('This opening pledge was already listed. Open the list to see it.');
    await tx.insert(pledgeOpenings).values({
      id: i.openingId, branchId, memberId: i.memberId, institutionBranchId: i.institutionBranchId, institutionPledgeNo: i.institutionPledgeNo, receiptDate: i.receiptDate,
      amountPaise: BigInt(i.amountPaise), rateBpsPerYear: i.rateBpsPerYear, interestMethod: i.interestMethod, minimumDays: i.minimumDays, dueDate: i.dueDate,
      goLiveDate: i.goLiveDate, accruedPaise: BigInt(i.accruedPaise), statementFileKey: i.statementFileKey, lines: i.lines, registerNote: i.registerNote || null,
      differences: i.differences || null, registeredBy: actor.staffId,
    });
    await createActionItem(tx, {
      kind: 'funding.pledgeOpeningToConfirm', assigneeRole: 'ACCOUNTS', branchId, entityType: 'pledge_opening', entityId: i.openingId,
      href: '/funding/pledges/opening', params: { ref: i.institutionPledgeNo }, dedupeKey: toConfirmKey(i.openingId),
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'pledge.opening_registered', entityType: 'pledge_opening', entityId: i.openingId,
      after: { memberId: i.memberId, institutionBranchId: i.institutionBranchId, amountPaise: i.amountPaise, loans: i.lines.length, differences: Boolean(i.differences) }, ip: actor.ip,
    });
    return { openingId: i.openingId };
  });
}

const decideSchema = z.object({ openingId: uuid, version: z.number().int().min(1) }).strict();
const rejectSchema = z.object({ openingId: uuid, version: z.number().int().min(1), reason: z.string().trim().min(3, 'Write a few words').max(500) }).strict();

async function lockOpening(tx: DbOrTx, actor: Actor, id: string, version: number, permission: Parameters<typeof can>[1]) {
  const [o] = await tx.select().from(pledgeOpenings).where(eq(pledgeOpenings.id, id)).for('update');
  if (!o || !can(actor, permission, { branchId: o.branchId })) throw new NotFoundError('This opening pledge was not found.');
  if (o.version !== version) throw new ConflictError('Someone changed this record. Reload and try again.');
  return o;
}

/** pledges.receipt.confirm — Accounts checks the listing against the statement (not the person who listed it). */
export async function confirmPledgeOpening(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.receipt.confirm');
  const i = parseInput(decideSchema, input);
  await db.transaction(async (tx) => {
    const o = await lockOpening(tx, actor, i.openingId, i.version, 'pledges.receipt.confirm');
    if (o.status !== 'REGISTERED') throw new ConflictError('This opening pledge was already checked.');
    if (o.registeredBy === actor.staffId) throw new ValidationError('Another person confirms what you listed.');
    await tx.update(pledgeOpenings).set({ status: 'CONFIRMED', confirmedBy: actor.staffId, confirmedAt: new Date(), version: o.version + 1 }).where(eq(pledgeOpenings.id, o.id));
    await completeActionItemsByDedupeKey(tx, toConfirmKey(o.id), actor.staffId);
    const next = o.differences
      ? { kind: 'funding.pledgeOpeningDifferences', role: 'OH' as const, key: differencesKey(o.id) }
      : { kind: 'funding.pledgeOpeningToSignOff', role: 'MD' as const, key: signOffKey(o.id) };
    await createActionItem(tx, {
      kind: next.kind, assigneeRole: next.role, branchId: o.branchId, entityType: 'pledge_opening', entityId: o.id, href: '/funding/pledges/opening',
      params: { ref: o.institutionPledgeNo }, dedupeKey: next.key,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.opening_confirmed', entityType: 'pledge_opening', entityId: o.id, after: { status: 'CONFIRMED' }, ip: actor.ip });
  });
}

/** pledges.opening.differences — the OH signs what differed from the old register (the statement wins — DV 7.357). */
export async function signPledgeOpeningDifferences(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'pledges.opening.differences');
  const i = parseInput(decideSchema, input);
  await db.transaction(async (tx) => {
    const o = await lockOpening(tx, actor, i.openingId, i.version, 'pledges.opening.differences');
    if (o.status !== 'CONFIRMED' || !o.differences || o.differencesSignedBy) throw new ConflictError('There are no differences to sign on this opening pledge.');
    await tx.update(pledgeOpenings).set({ differencesSignedBy: actor.staffId, differencesSignedAt: new Date(), version: o.version + 1 }).where(eq(pledgeOpenings.id, o.id));
    await completeActionItemsByDedupeKey(tx, differencesKey(o.id), actor.staffId);
    await createActionItem(tx, {
      kind: 'funding.pledgeOpeningToSignOff', assigneeRole: 'MD', branchId: o.branchId, entityType: 'pledge_opening', entityId: o.id, href: '/funding/pledges/opening',
      params: { ref: o.institutionPledgeNo }, dedupeKey: signOffKey(o.id),
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.opening_differences_signed', entityType: 'pledge_opening', entityId: o.id, after: { signed: true }, ip: actor.ip });
  });
}

/** pledges.receipt.confirm (while listed) or pledges.opening.signoff (once confirmed) — sends the listing back with a reason. */
export async function rejectPledgeOpening(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  const i = parseInput(rejectSchema, input);
  if (!can(actor, 'pledges.receipt.confirm') && !can(actor, 'pledges.opening.signoff')) assertCan(actor, 'pledges.opening.signoff');
  await db.transaction(async (tx) => {
    const [peek] = await tx.select({ status: pledgeOpenings.status }).from(pledgeOpenings).where(eq(pledgeOpenings.id, i.openingId));
    const perm = peek?.status === 'CONFIRMED' ? 'pledges.opening.signoff' : 'pledges.receipt.confirm';
    const o = await lockOpening(tx, actor, i.openingId, i.version, perm);
    if (o.status !== 'REGISTERED' && o.status !== 'CONFIRMED') throw new ConflictError('This opening pledge was already decided.');
    if (o.registeredBy === actor.staffId) throw new ValidationError('Another person decides what you listed.');
    await tx.update(pledgeOpenings).set({ status: 'REJECTED', rejectedBy: actor.staffId, rejectReason: i.reason, version: o.version + 1 }).where(eq(pledgeOpenings.id, o.id));
    for (const k of [toConfirmKey(o.id), differencesKey(o.id), signOffKey(o.id)]) await completeActionItemsByDedupeKey(tx, k, actor.staffId);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'pledge.opening_rejected', entityType: 'pledge_opening', entityId: o.id, after: { status: 'REJECTED' }, reason: i.reason, ip: actor.ip });
  });
}

/**
 * pledges.opening.signoff — an MD (not the person who listed or confirmed it) signs the opening pledge off: the pledge,
 * the lots at the institution and the opening balances, in one transaction (see the file header).
 */
export async function signOffPledgeOpening(db: DbOrTx, actor: Actor, input: unknown): Promise<{ pledgeId: string; ref: string }> {
  assertCan(actor, 'pledges.opening.signoff');
  const i = parseInput(decideSchema, input);
  const accounting = await getRequiredSetting(db, 'pledging.accounting');
  if (!actor.deviceId) throw new ValidationError('Sign in again on this phone before you do this, so the app knows which device you are using.');
  const deviceId = actor.deviceId;
  return db.transaction(async (tx) => {
    const o = await lockOpening(tx, actor, i.openingId, i.version, 'pledges.opening.signoff');
    if (o.status !== 'CONFIRMED') throw new ConflictError('This opening pledge is not waiting for sign-off.');
    if (o.registeredBy === actor.staffId || o.confirmedBy === actor.staffId) throw new ValidationError('A third person signs off: not the person who listed it or confirmed it.');
    if (o.differences && !o.differencesSignedBy) throw new ValidationError('The OH signs the differences first.');
    const lines = o.lines as PledgeOpeningLine[];
    const { rows } = await checkLoans(tx, lines, o.id, true);
    await tx.update(pledgeOpenings).set({ status: 'SIGNED_OFF', signedOffBy: actor.staffId, signedOffAt: sql`now()`, version: o.version + 1 }).where(eq(pledgeOpenings.id, o.id));
    const ref = await nextPledgeRef(tx);
    const acc = await pledgeAccounts(tx, { ref, branchId: o.branchId, memberId: o.memberId, institutionBranchId: o.institutionBranchId }, accounting.borrowedAs);
    const [k] = await tx.select({ code: concerns.code }).from(concerns).where(eq(concerns.id, rows[0]!.concernId));
    await ensureAccount(tx, { code: accountCode.openingEquity(k!.code), name: `Opening balances (${k!.code})`, type: 'EQUITY', kind: 'OTHER' });
    const accrued = o.accruedPaise;
    const t = await post(tx, actor, {
      kind: 'OPENING_BALANCE', businessDate: o.goLiveDate, branchId: o.branchId, concernId: rows[0]!.concernId, source: { type: 'pledge_opening', id: o.id },
      narration: `Pledge ${ref} running at go-live (${o.institutionPledgeNo}): borrowed and interest owed, from the institution's statement`,
      entries: [
        { accountCode: accountCode.openingEquity(k!.code), side: 'DR', amountPaise: o.amountPaise + accrued, loanId: null, memo: null },
        { accountCode: acc.loan.code, side: 'CR', amountPaise: o.amountPaise, loanId: null, memo: null },
        ...(accrued > 0n ? [{ accountCode: acc.payable.code, side: 'CR' as const, amountPaise: accrued, loanId: null, memo: null }] : []),
      ],
    });
    const grossMg = lines.reduce((s, l) => s + l.grossMg, 0);
    const netMg = lines.reduce((s, l) => s + l.netMg, 0);
    const now = new Date();
    await tx.insert(pledges).values({
      id: o.id, ref, branchId: o.branchId, memberId: o.memberId, institutionBranchId: o.institutionBranchId, rateCardId: null, status: 'ACTIVE',
      amountPaise: o.amountPaise, rateBpsPerYear: o.rateBpsPerYear, rateSource: 'OVERRIDE', rateReason: 'Running at go-live: the rate on the institution\'s statement',
      interestMethod: o.interestMethod, minimumDays: o.minimumDays, tenureDays: pledgeDaysBetween(o.receiptDate, o.dueDate), proposedBy: o.registeredBy, proposedAt: o.registeredAt,
      receiptFileKey: o.statementFileKey, institutionPledgeNo: o.institutionPledgeNo, receiptDate: o.receiptDate, receivedPaise: o.amountPaise,
      receiptRateBpsPerYear: o.rateBpsPerYear, chargesPaise: 0n, dueDate: o.dueDate, institutionGrossMg: grossMg, institutionNetMg: netMg,
      receiptRecordedBy: o.registeredBy, receiptRecordedAt: o.registeredAt, receiptConfirmedBy: o.confirmedBy, receiptConfirmedAt: o.confirmedAt,
      moneyInDate: o.receiptDate, moneyInBy: actor.staffId, moneyInTransactionId: t.transactionId, loanAccountId: acc.loan.id, interestPayableAccountId: acc.payable.id,
      opening: true,
    });
    const { weightToleranceMg } = await weighingTolerance(tx as Tx);
    const deliveredAt = new Date(`${o.goLiveDate}T12:00:00+05:30`);
    const lots: string[] = [];
    for (const l of lines) {
      const loan = rows.find((r) => r.id === l.loanId)!;
      const lotId = randomUUID();
      await tx.insert(goldLots).values({
        id: lotId, lotNo: await nextGoldLotNo(tx as Tx), ownerKind: 'LOAN', customerId: loan.customerId, branchId: o.branchId, status: 'PLEDGED_OUT',
        referenceGrossMg: l.grossMg, referenceNetMg: l.netMg, referencePhotoKeys: [o.statementFileKey], location: 'INSTITUTION', locationId: null, holderStaffId: null,
        createdBy: actor.staffId,
      });
      await tx.insert(custodyEvents).values({
        lotId, seq: 1, kind: 'OPENING', fromKind: 'CUSTOMER', toKind: 'INSTITUTION', weighedGrossMg: l.grossMg, weightSource: 'STATEMENT',
        referenceGrossMg: l.grossMg, referenceNetMg: l.netMg, differenceMg: 0, toleranceMg: weightToleranceMg, withinTolerance: true, photoKeys: [o.statementFileKey],
        deviceId, recordedBy: actor.staffId,
      });
      await tx.update(goldLots).set({ lastEventSeq: 1 }).where(eq(goldLots.id, lotId));
      await tx.update(loans).set({ goldLotId: lotId }).where(eq(loans.id, loan.id));
      await tx.insert(pledgeLots).values({
        pledgeId: o.id, lotId, loanId: loan.id, customerId: loan.customerId, statusBefore: 'UNDER_LOAN', grossMg: l.grossMg, netMg: l.netMg, open: true, deliveredAt, opening: true,
      });
      lots.push(lotId);
    }
    await tx.insert(pledgeEvents).values({ pledgeId: o.id, kind: 'OPENING', onDate: o.goLiveDate, amountPaise: o.amountPaise, recordedBy: actor.staffId, transactionId: t.transactionId, note: `Running at go-live (${o.institutionPledgeNo})` });
    if (accrued > 0n) {
      await tx.insert(pledgeEvents).values({ pledgeId: o.id, kind: 'INTEREST_ACCRUED', onDate: o.goLiveDate, amountPaise: accrued, cumulativePaise: accrued, transactionId: t.transactionId });
    }
    await completeActionItemsByDedupeKey(tx, signOffKey(o.id), actor.staffId);
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'pledge.opening_signed_off', entityType: 'pledge', entityId: o.id,
      after: { ref, transactionId: t.transactionId, lots, amountPaise: o.amountPaise.toString(), accruedPaise: accrued.toString(), at: now.toISOString() }, ip: actor.ip,
    });
    return { pledgeId: o.id, ref };
  });
}

/** pledges.view — opening pledges (waiting first, then decided), with their loans. */
export async function listPledgeOpenings(db: DbOrTx, actor: Actor): Promise<PledgeOpeningSummary[]> {
  assertCan(actor, 'pledges.view');
  const rows = await db.select({
    o: pledgeOpenings, memberName: ipmMembers.fullName, memberRef: ipmMembers.ref, institutionName: institutions.name, branchName: institutionBranches.name,
    pledgeRef: pledges.ref,
  }).from(pledgeOpenings).innerJoin(ipmMembers, eq(ipmMembers.id, pledgeOpenings.memberId))
    .innerJoin(institutionBranches, eq(institutionBranches.id, pledgeOpenings.institutionBranchId)).innerJoin(institutions, eq(institutions.id, institutionBranches.institutionId))
    .leftJoin(pledges, eq(pledges.id, pledgeOpenings.id));
  const visible = rows.filter((r) => can(actor, 'pledges.view', { branchId: r.o.branchId }));
  const loanIds = [...new Set(visible.flatMap((r) => (r.o.lines as PledgeOpeningLine[]).map((l) => l.loanId)))];
  const loanRows = loanIds.length ? await db.select({ id: loans.id, subHead: loans.subHead, name: customers.fullName }).from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId)).where(inArray(loans.id, loanIds)) : [];
  const order: Record<string, number> = { REGISTERED: 0, CONFIRMED: 1, SIGNED_OFF: 2, REJECTED: 3 };
  return visible.sort((a, b) => order[a.o.status]! - order[b.o.status]! || b.o.registeredAt.getTime() - a.o.registeredAt.getTime()).map(({ o, ...r }) => ({
    id: o.id, status: o.status, memberName: r.memberName, memberRef: r.memberRef, institutionName: r.institutionName, branchName: r.branchName,
    institutionPledgeNo: o.institutionPledgeNo, receiptDate: o.receiptDate, dueDate: o.dueDate, goLiveDate: o.goLiveDate, amountPaise: o.amountPaise, accruedPaise: o.accruedPaise,
    rateBpsPerYear: o.rateBpsPerYear, interestMethod: o.interestMethod, minimumDays: o.minimumDays, differences: o.differences, differencesSigned: o.differencesSignedBy !== null,
    registerNote: o.registerNote, rejectReason: o.rejectReason,
    lines: (o.lines as PledgeOpeningLine[]).map((l) => {
      const x = loanRows.find((y) => y.id === l.loanId);
      return { loanId: l.loanId, subHead: x?.subHead ?? '—', customerName: x?.name ?? '—', grossMg: l.grossMg, netMg: l.netMg };
    }),
    registeredBy: o.registeredBy, confirmedBy: o.confirmedBy, signedOffBy: o.signedOffBy, pledgeRef: r.pledgeRef, version: o.version,
  }));
}

/** pledges.manage — imported open gold loans with no lot, not in a live opening pledge (the form's choices). */
export async function pledgeOpeningLoanChoices(db: DbOrTx, actor: Actor): Promise<{ id: string; subHead: string; customerName: string; branchId: string }[]> {
  assertCan(actor, 'pledges.manage');
  const rows = await db.select({ id: loans.id, subHead: loans.subHead, customerName: customers.fullName, branchId: customers.branchId }).from(loans)
    .innerJoin(customers, eq(customers.id, loans.customerId))
    .where(and(eq(loans.source, 'IMPORT'), eq(loans.type, 'GOLD'), eq(loans.status, 'OPEN'), isNull(loans.goldLotId),
      sql`NOT EXISTS (SELECT 1 FROM gold_lot_openings g WHERE g.loan_id = ${loans.id} AND g.status <> 'REJECTED')`,
      sql`NOT EXISTS (SELECT 1 FROM pledge_openings p, jsonb_array_elements(p.lines) x WHERE p.status IN ('REGISTERED', 'CONFIRMED') AND x->>'loanId' = ${loans.id}::text)`))
    .orderBy(loans.subHead).limit(500);
  return rows.filter((r) => can(actor, 'pledges.manage', { branchId: r.branchId }));
}
