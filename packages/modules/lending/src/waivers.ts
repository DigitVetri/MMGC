// Stage 6 · F — waivers (PDF §10.2). A collector or the counter asks (WAIVER request, the chain by amount); the approved
// waiver is used at the counter with the payment that pays the rest (DV 6.200), in the payment's transaction; a reversed
// payment reverses its waiver (DV 6.202). Gold loans; interest and penal only. What may be waived and the caps are
// MMGC's (6.192–6.196, required settings, refused while unset).
import { z } from 'zod';
import {
  and, customers, desc, eq, gte, inArray, isNull, ledgerTransactions, loanEvents, loans, lt, requests, sql, staff, type DbOrTx, type Tx,
} from '@mmgc/db';
import {
  WAIVER_REASONS, addDays as addDaysIso, formatINR, paiseString, todayIST, waiverPayloadSchema, waiverProblems, waiverRequestDataSchema,
  type WaiverReason,
} from '@mmgc/domain';
import { ensureServicingAccounts, post, postWaiver } from '@mmgc/ledger';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, branchScope, can, getSetting, parseInput, type Actor,
} from '@mmgc/platform';
import { WITHDRAWN_APPROVAL_MESSAGE, closeToCompleteItem, raiseRequest } from '@mmgc/workflow';
import {
  SERVICING_MESSAGES, assertServiceable, goldDues, goldEngineState, nextEventSeq, postingContext, recogniseInterestInTx, servicingLoan,
  type ServicingLoan,
} from './servicing-state';

export const WAIVER_MESSAGES = {
  limitsUnset: 'An MD must set what may be waived and the limits, in Settings, before waivers can be asked for.',
  goldOnly: 'Waivers are for gold loans.',
  notUsable: 'This waiver cannot be used: it is not approved, was withdrawn, was used already or has lapsed.',
  otherLoan: 'This waiver is for another loan.',
  duesChanged: 'Less is due now than the waiver covers. Ask for a new waiver.',
  payTheRest: (rest: bigint) => `With the waiver, the customer pays at least the rest of the interest and penal: ${formatINR(rest)}.`,
  noBackdate: 'A waiver is used with a payment dated today.',
} as const;

const uuid = z.uuid();
const requestInputSchema = z.object({
  loanId: uuid,
  interestPaise: paiseString,
  penalPaise: paiseString,
  reason: z.enum(WAIVER_REASONS, 'Choose a reason'),
  note: z.string().trim().max(500).nullable().optional(),
}).strict();

/** The interest and penal due on a gold loan today. */
async function duesToday(db: DbOrTx, l: ServicingLoan, asOf: string): Promise<{ interestPaise: bigint; penalPaise: bigint }> {
  const d = goldDues(await goldEngineState(db, l), asOf, 'ORDINARY');
  return { interestPaise: d.interestDuePaise, penalPaise: d.penalDuePaise };
}

/** Waivers asked for this customer in the last 365 days that still count (waiting, approved or posted). */
async function waivedThisYear(db: DbOrTx, customerId: string, today: string): Promise<bigint> {
  const since = addDaysIso(today, -365);
  const [r] = await db.select({ s: sql<string>`coalesce(sum(${requests.amountPaise}), 0)::text` }).from(requests)
    .where(and(eq(requests.type, 'WAIVER'), eq(requests.customerId, customerId), inArray(requests.status, ['PENDING', 'RETURNED', 'COMPLETED']),
      isNull(requests.withdrawnAt), gte(requests.raisedAt, new Date(`${since}T00:00:00+05:30`))));
  return BigInt(r?.s ?? '0');
}

/** waivers.request: ask for a waiver of interest / penal on a gold loan (the chain decides who approves, by amount). */
export async function requestWaiver(db: DbOrTx, actor: Actor, input: unknown): Promise<{ requestId: string; ref: string }> {
  assertCan(actor, 'waivers.request');
  const v = parseInput(requestInputSchema, input);
  const limits = await getSetting(db, 'waivers.limits');
  if (!limits) throw new ValidationError(WAIVER_MESSAGES.limitsUnset);
  return db.transaction(async (tx) => {
    const l = await servicingLoan(tx, v.loanId);
    if (!can(actor, 'waivers.request', { branchId: l.branchId })) throw new NotFoundError(SERVICING_MESSAGES.notFound);
    assertServiceable(l);
    if (l.type !== 'GOLD') throw new ValidationError(WAIVER_MESSAGES.goldOnly);
    const today = todayIST();
    const due = await duesToday(tx, l, today);
    const w = { interestPaise: BigInt(v.interestPaise), penalPaise: BigInt(v.penalPaise) };
    const problems = waiverProblems(w, due, limits, await waivedThisYear(tx, l.customerId, today));
    if (problems.length > 0) throw new ValidationError(problems.join(' '), { interestPaise: problems[0]! });
    const data = waiverRequestDataSchema.parse({
      loanId: l.id, interestPaise: v.interestPaise, penalPaise: v.penalPaise, reason: v.reason, note: v.note ?? null,
      dueInterestPaise: due.interestPaise.toString(), duePenalPaise: due.penalPaise.toString(),
    });
    const amountPaise = (w.interestPaise + w.penalPaise).toString();
    const r = await raiseRequest(tx, actor, { type: 'WAIVER', customerId: l.customerId, amountPaise, loanId: l.id, data });
    return { requestId: r.requestId, ref: r.ref };
  });
}

export interface UsableWaiver {
  requestId: string;
  ref: string;
  interestPaise: bigint;
  penalPaise: bigint;
  reason: WaiverReason;
  approvedOn: string;
  validUntil: string;
}

/** The approved waivers of a loan the counter may still use (not withdrawn, not used, within waivers.validityDays). */
export async function usableWaivers(db: DbOrTx, actor: Actor, loanId: string): Promise<UsableWaiver[]> {
  assertCan(actor, 'payments.post');
  if (!uuid.safeParse(loanId).success) return [];
  const days = await getSetting(db, 'waivers.validityDays');
  const today = todayIST();
  const rows = await db.select({ id: requests.id, ref: requests.ref, data: requests.data, closedAt: requests.closedAt, raisedAt: requests.raisedAt })
    .from(requests)
    .where(and(eq(requests.type, 'WAIVER'), eq(requests.loanId, loanId), eq(requests.status, 'COMPLETED'), isNull(requests.withdrawnAt),
      sql`NOT EXISTS (SELECT 1 FROM loan_events e WHERE e.kind = 'WAIVER' AND e.payload->>'requestId' = ${requests.id}::text)`))
    .orderBy(desc(requests.raisedAt));
  const out: UsableWaiver[] = [];
  for (const r of rows) {
    const d = waiverRequestDataSchema.parse(r.data);
    const approvedOn = istDate(r.closedAt ?? r.raisedAt);
    const validUntil = addDaysIso(approvedOn, days);
    if (validUntil < today) continue;
    out.push({ requestId: r.id, ref: r.ref, interestPaise: BigInt(d.interestPaise), penalPaise: BigInt(d.penalPaise), reason: d.reason, approvedOn, validUntil });
  }
  return out;
}

const istDate = (d: Date): string => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

/**
 * Inside postPaymentInTx (the loan locked, before the payment's plan): use the approved waiver. Recognises interest first
 * (source the payment), posts the WAIVER (DR interest waived / CR the receivables) and writes the WAIVER event, so the
 * payment is planned on what is left. The payment must pay at least the rest of the interest and penal (DV 6.200).
 */
export async function applyWaiverInTx(
  tx: Tx, actor: Actor, l: ServicingLoan, input: { requestId: string; paymentId: string; businessDate: string; amountPaise: bigint },
): Promise<{ interestPaise: bigint; penalPaise: bigint; loanEventId: string; ledgerTransactionId: string; recognitionTransactionId: string | null }> {
  if (input.businessDate !== todayIST()) throw new ValidationError(WAIVER_MESSAGES.noBackdate);
  if (l.type !== 'GOLD') throw new ValidationError(WAIVER_MESSAGES.goldOnly);
  const [r] = await tx.select().from(requests).where(eq(requests.id, input.requestId)).for('update');
  if (!r || r.type !== 'WAIVER') throw new NotFoundError(WAIVER_MESSAGES.notUsable);
  if (r.loanId !== l.id) throw new ValidationError(WAIVER_MESSAGES.otherLoan);
  if (r.withdrawnAt) throw new ConflictError(WITHDRAWN_APPROVAL_MESSAGE);
  const days = await getSetting(tx, 'waivers.validityDays');
  if (r.status !== 'COMPLETED' || addDaysIso(istDate(r.closedAt ?? r.raisedAt), days) < input.businessDate) throw new ConflictError(WAIVER_MESSAGES.notUsable);
  const [used] = await tx.select({ id: loanEvents.id }).from(loanEvents)
    .where(and(eq(loanEvents.kind, 'WAIVER'), sql`${loanEvents.payload}->>'requestId' = ${r.id}`));
  if (used) throw new ConflictError(WAIVER_MESSAGES.notUsable);
  const d = waiverRequestDataSchema.parse(r.data);
  const w = { interestPaise: BigInt(d.interestPaise), penalPaise: BigInt(d.penalPaise) };
  const due = await duesToday(tx, l, input.businessDate);
  if (w.interestPaise > due.interestPaise || w.penalPaise > due.penalPaise) throw new ConflictError(WAIVER_MESSAGES.duesChanged);
  const rest = due.interestPaise - w.interestPaise + due.penalPaise - w.penalPaise;
  if (input.amountPaise < rest) throw new ValidationError(WAIVER_MESSAGES.payTheRest(rest), { amountPaise: WAIVER_MESSAGES.payTheRest(rest) });
  await closeToCompleteItem(tx, r.id, actor.staffId);
  // Interest first, so the receivables hold what is waived (source the payment: the payment names it, and its reversal mirrors it).
  const recognised = await recogniseInterestInTx(tx, actor, l, due, input.businessDate, { type: 'payment', id: input.paymentId });
  await ensureServicingAccounts(tx, { concernId: l.concernId, concernCode: l.concernCode, loanType: l.type });
  const posted = await post(tx, actor, postWaiver({ ...postingContext(l, input.businessDate), requestId: r.id, requestRef: r.ref, ...w }));
  const payload = waiverPayloadSchema.parse({ requestId: r.id, paymentId: input.paymentId, interestPaise: d.interestPaise, penalPaise: d.penalPaise });
  const [ev] = await tx.insert(loanEvents).values({
    loanId: l.id, seq: await nextEventSeq(tx, l.id), kind: 'WAIVER', eventDate: input.businessDate, principalPaise: 0n, interestPaise: w.interestPaise,
    payload, createdBy: actor.staffId,
  }).returning({ id: loanEvents.id });
  return { ...w, loanEventId: ev!.id, ledgerTransactionId: posted.transactionId, recognitionTransactionId: recognised.interestTransactionId };
}

/** For reversePayment: the WAIVER event and posting that went with a payment (null when none). */
export async function waiverOfPayment(db: DbOrTx, paymentId: string): Promise<{ loanEventId: string; ledgerTransactionId: string; requestId: string } | null> {
  const [e] = await db.select({ id: loanEvents.id, payload: loanEvents.payload }).from(loanEvents)
    .where(and(eq(loanEvents.kind, 'WAIVER'), sql`${loanEvents.payload}->>'paymentId' = ${paymentId}`));
  if (!e) return null;
  const p = waiverPayloadSchema.parse(e.payload);
  const [t] = await db.select({ id: ledgerTransactions.id }).from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.kind, 'WAIVER'), eq(ledgerTransactions.sourceType, 'request'), eq(ledgerTransactions.sourceId, p.requestId)));
  if (!t) throw new ConflictError('The waiver of this payment has no posting.');
  return { loanEventId: e.id, ledgerTransactionId: t.id, requestId: p.requestId };
}

export interface WaiverReportRow {
  date: string;
  ref: string;
  subHead: string;
  customerName: string;
  customerCid: string;
  interestPaise: bigint;
  penalPaise: bigint;
  reason: WaiverReason;
  note: string | null;
  raisedBy: string;
  reversed: boolean;
}

/** waivers.report: the waivers posted in a month (YYYY-MM), with who asked and why (the monthly waiver report). */
export async function waiverReport(db: DbOrTx, actor: Actor, month: string): Promise<WaiverReportRow[]> {
  assertCan(actor, 'waivers.report');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ValidationError('Choose a month.');
  const from = `${month}-01`;
  const to = addMonthIso(from);
  const scope = branchScope(actor, 'waivers.report');
  const rows = await db.select({
    id: loanEvents.id, date: loanEvents.eventDate, payload: loanEvents.payload, ref: requests.ref, data: requests.data, subHead: loans.subHead,
    customerName: customers.fullName, customerCid: customers.cid, raisedBy: staff.name,
    reversed: sql<boolean>`EXISTS (SELECT 1 FROM loan_events r WHERE r.kind = 'REVERSAL' AND r.payload->>'reversesEventId' = ${loanEvents.id}::text)`,
  }).from(loanEvents)
    .innerJoin(requests, sql`${requests.id}::text = ${loanEvents.payload}->>'requestId'`)
    .innerJoin(loans, eq(loans.id, loanEvents.loanId)).innerJoin(customers, eq(customers.id, loans.customerId))
    .innerJoin(staff, eq(staff.id, requests.raisedBy))
    .where(and(eq(loanEvents.kind, 'WAIVER'), gte(loanEvents.eventDate, from), lt(loanEvents.eventDate, to), scope ? eq(customers.branchId, scope) : undefined))
    .orderBy(loanEvents.eventDate, loanEvents.seq);
  return rows.map((r) => {
    const p = waiverPayloadSchema.parse(r.payload);
    const d = waiverRequestDataSchema.parse(r.data);
    return {
      date: r.date, ref: r.ref, subHead: r.subHead, customerName: r.customerName, customerCid: r.customerCid, interestPaise: BigInt(p.interestPaise),
      penalPaise: BigInt(p.penalPaise), reason: d.reason, note: d.note, raisedBy: r.raisedBy, reversed: r.reversed,
    };
  });
}

const addMonthIso = (first: string): string => {
  const [y, m] = first.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
};
