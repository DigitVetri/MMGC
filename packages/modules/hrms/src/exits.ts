// Stage 9 · F — advances, expense claims, exit and final settlement.
//   advance    → the person asks (within staffLoans.limits) → an MD approves → Accounts prepares the payment from a bank
//                account, a second Accounts person checks it with the bank's reference (STAFF_ADVANCE posting) → payroll
//                recovers it month by month (amount ÷ months, never more than what is left); the settlement takes the rest.
//   claim      → the person claims (category, date, amount, bill number) within expenses.claims → the OH or an MD (not the
//                claimant) approves → the next payroll pays it (REIMBURSEMENT, outside taxable gross).
//   exit       → HR, the OH or an MD marks it: the leaver's access goes in the same transaction (PDF §17); five desks clear it
//                (the Locker refuses while gold or a hand-over is still with the leaver); HR prepares the settlement (any
//                advance left is taken automatically); an MD approves once every desk has cleared (DB); Accounts pays with a
//                second person (FINAL_SETTLEMENT posting).
import { z } from 'zod';
import { employeeExits, employees, eq, exitClearances, expenseClaims, sql, staffAdvances, type DbOrTx } from '@mmgc/db';
import { ADVANCE_PAYROLL_LABEL, CLEARANCE_DESKS, EXIT_KINDS, addDays, advanceInstalment, todayIST, type ClearanceDesk } from '@mmgc/domain';
import { ensureAccount, post } from '@mmgc/ledger';
import {
  ConflictError, ForbiddenError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, can, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput,
  recordAudit, removeAccessForExit, type Actor,
} from '@mmgc/platform';

const toPaise = (rupees: string) => {
  const m = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(rupees.trim().replace(/,/g, ''));
  if (!m) throw new ValidationError(`"${rupees}" is not an amount in rupees.`);
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
};
const ISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.');

async function myEmployee(db: DbOrTx, actor: Actor) {
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e || e.status === 'EXITED') throw new ForbiddenError('Your login is not linked to an employee record.');
  return e;
}

async function bankAccountCode(db: DbOrTx, accountId: string) {
  const [a] = (await db.execute(sql`SELECT code FROM ledger_accounts WHERE id = ${accountId} AND kind = 'BANK' AND active`)).rows as { code: string }[];
  if (!a) throw new ValidationError('Choose one of MMGC\'s bank accounts.');
  return a.code;
}

// ── Advances ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the person still owes: advances paid less every recovery in an approved or paid payroll and any settlement. */
export async function advanceBalance(db: DbOrTx, employeeId: string, excludeRunId?: string): Promise<bigint> {
  const [r] = (await db.execute(sql`SELECT
      (SELECT coalesce(sum(amount_paise), 0) FROM staff_advances WHERE employee_id = ${employeeId} AND status = 'PAID')
      - (SELECT coalesce(sum((a->>'paise')::bigint), 0) FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id, jsonb_array_elements(l.adjustments) a
          WHERE l.employee_id = ${employeeId} AND r.status IN ('APPROVED', 'PAID') AND a->>'label' = ${ADVANCE_PAYROLL_LABEL}
            ${excludeRunId ? sql`AND r.id <> ${excludeRunId}` : sql``})
      - (SELECT coalesce(sum((i->>'paise')::bigint), 0) FROM employee_exits x, jsonb_array_elements(coalesce(x.settlement_items, '[]'::jsonb)) i
          WHERE x.employee_id = ${employeeId} AND x.status IN ('APPROVED', 'PAID') AND i->>'label' = ${ADVANCE_PAYROLL_LABEL}) AS left`)).rows as { left: string }[];
  return BigInt(r!.left);
}

/** For payroll: this month's recovery (each paid advance's instalment, never more than what is left). */
export async function advanceRecoveryFor(db: DbOrTx, employeeId: string, runId: string): Promise<bigint> {
  const left = await advanceBalance(db, employeeId, runId);
  if (left <= 0n) return 0n;
  const paid = await db.select().from(staffAdvances).where(sql`${staffAdvances.employeeId} = ${employeeId} AND ${staffAdvances.status} = 'PAID'`);
  const per = paid.reduce((s, a) => s + advanceInstalment(a.amountPaise, a.months, a.amountPaise), 0n);
  return per < left ? per : left;
}

/** The signed-in person asks for an advance. */
export async function requestAdvance(db: DbOrTx, actor: Actor, input: { rupees: string; months: number; reason: string }) {
  assertCan(actor, 'attendance.self');
  const v = parseInput(z.object({ rupees: z.string(), months: z.number().int().min(1).max(60), reason: z.string().trim().min(5).max(300) }), input);
  const limits = await getSetting(db, 'staffLoans.limits');
  if (!limits) throw new ValidationError('An MD must set the advance limits (most per advance, months, how many at once), in Settings.');
  const paise = toPaise(v.rupees);
  if (paise <= 0n) throw new ValidationError('Enter an amount.');
  if (paise > BigInt(limits.maxPaise)) throw new ValidationError(`An advance may be at most ₹${Number(limits.maxPaise) / 100}.`);
  if (v.months > limits.maxMonths) throw new ValidationError(`An advance is recovered over at most ${limits.maxMonths} months.`);
  return db.transaction(async (tx) => {
    const e = await myEmployee(tx, actor);
    await tx.execute(sql`SELECT 1 FROM employees WHERE id = ${e.id} FOR UPDATE`);
    const open = (await tx.select().from(staffAdvances).where(sql`${staffAdvances.employeeId} = ${e.id} AND ${staffAdvances.status} IN ('REQUESTED', 'APPROVED')`)).length
      + ((await advanceBalance(tx, e.id)) > 0n ? 1 : 0);
    if (open >= limits.maxOpen) throw new ConflictError(`At most ${limits.maxOpen} advance(s) may run at once.`);
    const [a] = await tx.insert(staffAdvances).values({ employeeId: e.id, amountPaise: paise, months: v.months, reason: v.reason, requestedBy: actor.staffId }).returning({ id: staffAdvances.id });
    await createActionItem(tx, { kind: 'hr.advanceStep', assigneeRole: 'MD', branchId: e.branchId, entityType: 'staff_advance', entityId: a!.id, href: '/hr/advances', params: { name: e.fullName, step: 'approve' }, dedupeKey: `hr.advanceStep:${a!.id}:approve` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'advance.requested', entityType: 'employee', entityId: e.id, after: { paise: paise.toString(), months: v.months }, ip: actor.ip });
    return { advanceId: a!.id };
  });
}

/** advances.decide — an MD (not the person) approves or rejects. */
export async function decideAdvance(db: DbOrTx, actor: Actor, input: { advanceId: string; approve: boolean; note?: string | null }) {
  assertCan(actor, 'advances.decide');
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(staffAdvances).where(eq(staffAdvances.id, input.advanceId)).for('update');
    if (!a) throw new NotFoundError('This advance was not found.');
    if (a.status !== 'REQUESTED') throw new ConflictError('This advance is already decided.');
    assertDifferentPeople(a.requestedBy, actor.staffId, 'ask for and approve the same advance');
    if (!input.approve && !input.note?.trim()) throw new ValidationError('Say why it is rejected.');
    await tx.update(staffAdvances).set({ status: input.approve ? 'APPROVED' : 'REJECTED', decidedBy: actor.staffId, decidedNote: input.note?.trim() || null }).where(eq(staffAdvances.id, a.id));
    await completeActionItemsByDedupeKey(tx, `hr.advanceStep:${a.id}:approve`);
    if (input.approve) await createActionItem(tx, { kind: 'hr.advanceStep', assigneeRole: 'ACCOUNTS', entityType: 'staff_advance', entityId: a.id, href: '/hr/advances', params: { name: '', step: 'pay' }, dedupeKey: `hr.advanceStep:${a.id}:pay` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: input.approve ? 'advance.approved' : 'advance.rejected', entityType: 'employee', entityId: a.employeeId, reason: input.note ?? null, after: { advanceId: a.id }, ip: actor.ip });
  });
}

/** advances.pay — Accounts prepares; a second Accounts person checks with the bank's reference and the advance is posted. */
export async function payAdvance(db: DbOrTx, actor: Actor, input: { advanceId: string; step: 'prepare'; fromAccountId: string } | { advanceId: string; step: 'check'; reference: string }) {
  assertCan(actor, 'advances.pay');
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(staffAdvances).where(eq(staffAdvances.id, input.advanceId)).for('update');
    if (!a || a.status !== 'APPROVED') throw new ConflictError('Only an approved advance can be paid.');
    const [e] = await tx.select().from(employees).where(eq(employees.id, a.employeeId));
    if (e!.staffId === actor.staffId) throw new ForbiddenError('You cannot pay your own advance.');
    if (input.step === 'prepare') {
      if (a.payPreparedBy) throw new ConflictError('This payment is already prepared; a second person checks it.');
      await bankAccountCode(tx, input.fromAccountId);
      await tx.update(staffAdvances).set({ payPreparedBy: actor.staffId, paymentAccountId: input.fromAccountId }).where(eq(staffAdvances.id, a.id));
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'advance.payment_prepared', entityType: 'employee', entityId: a.employeeId, after: { advanceId: a.id }, ip: actor.ip });
      return;
    }
    if (!a.payPreparedBy || !a.paymentAccountId) throw new ConflictError('Prepare the payment first.');
    assertDifferentPeople(a.payPreparedBy, actor.staffId, 'prepare and check the same advance payment');
    const ref = parseInput(z.string().trim().min(4).max(60), input.reference);
    await ensureAccount(tx, { code: 'STAFF_ADVANCE', name: 'Advances to staff', type: 'ASSET', kind: 'OTHER' });
    const { transactionId } = await post(tx, actor, {
      kind: 'STAFF_ADVANCE', businessDate: todayIST(), branchId: e!.branchId, source: { type: 'staff_advance', id: a.id }, narration: `Advance to ${e!.fullName} (${e!.code}) · ${ref}`,
      entries: [{ accountCode: 'STAFF_ADVANCE', side: 'DR', amountPaise: a.amountPaise }, { accountCode: await bankAccountCode(tx, a.paymentAccountId), side: 'CR', amountPaise: a.amountPaise }],
    });
    await tx.update(staffAdvances).set({ status: 'PAID', payCheckedBy: actor.staffId, paymentRef: ref, transactionId }).where(eq(staffAdvances.id, a.id));
    await completeActionItemsByDedupeKey(tx, `hr.advanceStep:${a.id}:pay`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'advance.paid', entityType: 'employee', entityId: a.employeeId, after: { advanceId: a.id, reference: ref }, ip: actor.ip });
  });
}

const advanceRows = (where: ReturnType<typeof sql>) => sql`SELECT a.id, a.amount_paise::text AS amount, a.months, a.reason, a.status, a.requested_by, a.pay_prepared_by, a.decided_note,
    a.created_at, e.id AS employee_id, e.code, e.full_name FROM staff_advances a JOIN employees e ON e.id = a.employee_id WHERE ${where} ORDER BY a.created_at DESC LIMIT 200`;
type AdvanceRow = { id: string; amount: string; months: number; reason: string; status: string; requested_by: string; pay_prepared_by: string | null; decided_note: string | null; employee_id: string; code: string; full_name: string };

/** advances.decide or advances.pay — every advance, newest first. */
export async function listAdvances(db: DbOrTx, actor: Actor) {
  if (!can(actor, 'advances.decide') && !can(actor, 'advances.pay') && !can(actor, 'exits.settle')) throw new ForbiddenError('You cannot see advances.');
  return (await db.execute(advanceRows(sql`true`))).rows as AdvanceRow[];
}

/** The signed-in person's advances and what is left. */
export async function myAdvances(db: DbOrTx, actor: Actor) {
  const [e] = await db.select().from(employees).where(eq(employees.staffId, actor.staffId));
  if (!e) return null;
  return { rows: (await db.execute(advanceRows(sql`a.employee_id = ${e.id}`))).rows as AdvanceRow[], leftPaise: await advanceBalance(db, e.id) };
}

// ── Expense claims ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The signed-in person claims an expense. */
export async function submitClaim(db: DbOrTx, actor: Actor, input: { category: string; spentOn: string; rupees: string; billNo?: string | null; note: string }) {
  assertCan(actor, 'attendance.self');
  const v = parseInput(z.object({ category: z.string(), spentOn: ISO, rupees: z.string(), billNo: z.string().trim().max(40).nullish(), note: z.string().trim().min(3).max(300) }), input);
  const rules = await getSetting(db, 'expenses.claims');
  if (!rules) throw new ValidationError('An MD must set the expense claim categories and how old a bill may be, in Settings.');
  const cat = rules.categories.find((c) => c.code === v.category);
  if (!cat) throw new ValidationError('Choose a category.');
  const paise = toPaise(v.rupees);
  if (paise <= 0n) throw new ValidationError('Enter an amount.');
  if (cat.maxPaise !== null && paise > BigInt(cat.maxPaise)) throw new ValidationError(`${cat.name} claims are at most ₹${Number(cat.maxPaise) / 100}.`);
  const today = todayIST();
  if (v.spentOn > today) throw new ValidationError('The date cannot be in the future.');
  if (v.spentOn < addDays(today, -rules.withinDays)) throw new ValidationError(`Claims must be made within ${rules.withinDays} days.`);
  return db.transaction(async (tx) => {
    const e = await myEmployee(tx, actor);
    const [c] = await tx.insert(expenseClaims).values({ employeeId: e.id, category: cat.code, spentOn: v.spentOn, amountPaise: paise, billNo: v.billNo?.trim() || null, note: v.note, createdBy: actor.staffId })
      .onConflictDoNothing().returning({ id: expenseClaims.id });
    if (!c) throw new ConflictError('This bill is already claimed.');
    await createActionItem(tx, { kind: 'hr.claimToDecide', assigneeRole: 'OH', branchId: e.branchId, entityType: 'expense_claim', entityId: c.id, href: '/hr/claims', params: { name: e.fullName, amount: (Number(paise) / 100).toFixed(2) }, dedupeKey: `hr.claimToDecide:${c.id}` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'claim.submitted', entityType: 'employee', entityId: e.id, after: { category: cat.code, paise: paise.toString(), spentOn: v.spentOn }, ip: actor.ip });
    return { claimId: c.id };
  });
}

/** claims.decide — the OH or an MD (not the claimant) approves or rejects. */
export async function decideClaim(db: DbOrTx, actor: Actor, input: { claimId: string; approve: boolean; note?: string | null }) {
  assertCan(actor, 'claims.decide');
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(expenseClaims).where(eq(expenseClaims.id, input.claimId)).for('update');
    if (!c) throw new NotFoundError('This claim was not found.');
    if (c.status !== 'SUBMITTED') throw new ConflictError('This claim is already decided.');
    assertDifferentPeople(c.createdBy, actor.staffId, 'claim and approve the same expense');
    if (!input.approve && !input.note?.trim()) throw new ValidationError('Say why it is rejected.');
    await tx.update(expenseClaims).set({ status: input.approve ? 'APPROVED' : 'REJECTED', decidedBy: actor.staffId, decidedNote: input.note?.trim() || null }).where(eq(expenseClaims.id, c.id));
    await completeActionItemsByDedupeKey(tx, `hr.claimToDecide:${c.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: input.approve ? 'claim.approved' : 'claim.rejected', entityType: 'employee', entityId: c.employeeId, reason: input.note ?? null, after: { claimId: c.id }, ip: actor.ip });
  });
}

/** For payroll: approved claims up to the month's end not yet in another run join this run; returns their total. */
export async function claimsForRun(db: DbOrTx, employeeId: string, runId: string, monthEnd: string): Promise<bigint> {
  const rows = (await db.execute(sql`UPDATE expense_claims SET payroll_run_id = ${runId}
    WHERE employee_id = ${employeeId} AND status = 'APPROVED' AND spent_on <= ${monthEnd} AND (payroll_run_id IS NULL OR payroll_run_id = ${runId})
    RETURNING amount_paise::text AS a`)).rows as { a: string }[];
  return rows.reduce((s, r) => s + BigInt(r.a), 0n);
}

const claimRows = (where: ReturnType<typeof sql>) => sql`SELECT c.id, c.category, c.spent_on::text, c.amount_paise::text AS amount, c.bill_no, c.note, c.status, c.created_by, c.decided_note,
    r.month AS paid_in, r.status AS run_status, e.code, e.full_name FROM expense_claims c JOIN employees e ON e.id = c.employee_id LEFT JOIN payroll_runs r ON r.id = c.payroll_run_id
    WHERE ${where} ORDER BY c.created_at DESC LIMIT 300`;
type ClaimRow = { id: string; category: string; spent_on: string; amount: string; bill_no: string | null; note: string; status: string; created_by: string; decided_note: string | null; paid_in: string | null; run_status: string | null; code: string; full_name: string };

/** claims.decide — every claim, newest first. */
export async function listClaims(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'claims.decide');
  return (await db.execute(claimRows(sql`true`))).rows as ClaimRow[];
}

/** The signed-in person's claims. */
export async function myClaims(db: DbOrTx, actor: Actor) {
  return (await db.execute(claimRows(sql`e.staff_id = ${actor.staffId}`))).rows as ClaimRow[];
}

// ── Exit and final settlement ─────────────────────────────────────────────────────────────────────────────────────────

/** exits.manage — mark an exit: the leaver's access goes now; the five desks are asked to clear. */
export async function markExit(db: DbOrTx, actor: Actor, input: { employeeId: string; kind: string; lastDay: string; reason: string }) {
  assertCan(actor, 'exits.manage');
  const v = parseInput(z.object({ employeeId: z.string().uuid(), kind: z.enum(EXIT_KINDS), lastDay: ISO, reason: z.string().trim().min(5).max(500) }), input);
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(employees).where(eq(employees.id, v.employeeId)).for('update');
    if (!e) throw new NotFoundError('This employee was not found.');
    if (e.staffId === actor.staffId) throw new ForbiddenError('You cannot mark your own exit.');
    const [x] = await tx.insert(employeeExits).values({ employeeId: e.id, kind: v.kind, lastDay: v.lastDay, reason: v.reason, markedBy: actor.staffId, accessRemovedAt: e.staffId ? new Date() : null })
      .onConflictDoNothing().returning({ id: employeeExits.id });
    if (!x) throw new ConflictError('This person\'s exit is already marked.');
    if (e.staffId) await removeAccessForExit(tx, actor, e.staffId);
    const status = v.lastDay <= todayIST() || v.kind !== 'RESIGNATION' ? 'EXITED' : 'ON_NOTICE';
    if (status !== e.status) await tx.update(employees).set({ status }).where(eq(employees.id, e.id));
    for (const desk of Object.keys(CLEARANCE_DESKS) as ClearanceDesk[]) {
      await tx.insert(exitClearances).values({ exitId: x.id, desk });
      await createActionItem(tx, { kind: 'hr.exitClearance', assigneeRole: CLEARANCE_DESKS[desk], branchId: e.branchId, entityType: 'employee_exit', entityId: x.id, href: `/hr/exits/${x.id}`, params: { name: e.fullName, code: e.code }, dedupeKey: `hr.exitClearance:${x.id}:${desk}` });
    }
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'exit.marked', entityType: 'employee', entityId: e.id, reason: v.reason, after: { kind: v.kind, lastDay: v.lastDay, accessRemoved: !!e.staffId }, ip: actor.ip });
    return { exitId: x.id };
  });
}

/** exits.clear — a desk clears (the person must hold that desk's role and not be the leaver). The Locker refuses while gold
 *  or a hand-over is still with the leaver. */
export async function clearExit(db: DbOrTx, actor: Actor, input: { exitId: string; desk: string; note?: string | null }) {
  assertCan(actor, 'exits.clear');
  const desk = parseInput(z.enum(Object.keys(CLEARANCE_DESKS) as [ClearanceDesk, ...ClearanceDesk[]]), input.desk);
  if (!actor.roles.includes(CLEARANCE_DESKS[desk] as never)) throw new ForbiddenError('This desk is cleared by someone else.');
  return db.transaction(async (tx) => {
    const [x] = await tx.select().from(employeeExits).where(eq(employeeExits.id, input.exitId));
    if (!x) throw new NotFoundError('This exit was not found.');
    const [e] = await tx.select().from(employees).where(eq(employees.id, x.employeeId));
    if (e!.staffId === actor.staffId) throw new ForbiddenError('You cannot clear your own exit.');
    if (desk === 'LOCKER' && e!.staffId) {
      const [held] = (await tx.execute(sql`SELECT
        (SELECT count(*) FROM gold_lots WHERE holder_staff_id = ${e!.staffId} AND location = 'STAFF')::int AS lots,
        (SELECT count(*) FROM custody_handovers WHERE (from_staff_id = ${e!.staffId} OR to_staff_id = ${e!.staffId}) AND status = 'PENDING_RECEIPT')::int AS handovers`)).rows as { lots: number; handovers: number }[];
      if (held!.lots || held!.handovers) throw new ConflictError(`Gold is still with the leaver (${held!.lots} lot(s), ${held!.handovers} open hand-over(s)). Take it back first.`);
    }
    const r = await tx.update(exitClearances).set({ doneBy: actor.staffId, doneAt: new Date(), note: input.note?.trim() || null })
      .where(sql`${exitClearances.exitId} = ${x.id} AND ${exitClearances.desk} = ${desk} AND ${exitClearances.doneAt} IS NULL`).returning();
    if (!r.length) throw new ConflictError('This desk has already cleared.');
    await completeActionItemsByDedupeKey(tx, `hr.exitClearance:${x.id}:${desk}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'exit.cleared', entityType: 'employee', entityId: x.employeeId, after: { desk }, ip: actor.ip });
  });
}

const itemSchema = z.object({ kind: z.enum(['EARN', 'DEDUCT']), label: z.string().trim().min(2).max(60), rupees: z.string() });

/** exits.settle — HR prepares (or re-prepares) the settlement; any advance left is taken automatically. */
export async function prepareSettlement(db: DbOrTx, actor: Actor, input: { exitId: string; items: { kind: 'EARN' | 'DEDUCT'; label: string; rupees: string }[] }) {
  assertCan(actor, 'exits.settle');
  const v = parseInput(z.object({ exitId: z.string().uuid(), items: z.array(itemSchema).max(30) }), input);
  return db.transaction(async (tx) => {
    const [x] = await tx.select().from(employeeExits).where(eq(employeeExits.id, v.exitId)).for('update');
    if (!x) throw new NotFoundError('This exit was not found.');
    if (x.status !== 'CLEARING' && x.status !== 'PREPARED') throw new ConflictError('This settlement is already approved.');
    const items = v.items.filter((i) => i.label !== ADVANCE_PAYROLL_LABEL).map((i) => ({ kind: i.kind, label: i.label, paise: toPaise(i.rupees).toString() })).filter((i) => i.paise !== '0');
    const left = await advanceBalance(tx, x.employeeId);
    if (left > 0n) items.push({ kind: 'DEDUCT', label: ADVANCE_PAYROLL_LABEL, paise: left.toString() });
    const net = items.reduce((s, i) => s + (i.kind === 'EARN' ? 1n : -1n) * BigInt(i.paise), 0n);
    if (net < 0n) throw new ValidationError(`Deductions are ₹${Number(-net) / 100} more than what is owed; recover the rest separately and lower the deductions.`);
    await tx.update(employeeExits).set({ status: 'PREPARED', settlementItems: items, settlementNetPaise: net, preparedBy: actor.staffId }).where(eq(employeeExits.id, x.id));
    await createActionItem(tx, { kind: 'hr.settlementStep', assigneeRole: 'MD', entityType: 'employee_exit', entityId: x.id, href: `/hr/exits/${x.id}`, params: { step: 'approve' }, dedupeKey: `hr.settlementStep:${x.id}:approve` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'exit.settlement_prepared', entityType: 'employee', entityId: x.employeeId, after: { items, netPaise: net.toString() }, ip: actor.ip });
    return { netPaise: net };
  });
}

/** exits.approve — an MD (not the preparer) approves once every desk has cleared (DB). */
export async function approveSettlement(db: DbOrTx, actor: Actor, input: { exitId: string }) {
  assertCan(actor, 'exits.approve');
  return db.transaction(async (tx) => {
    const [x] = await tx.select().from(employeeExits).where(eq(employeeExits.id, input.exitId)).for('update');
    if (!x || x.status !== 'PREPARED') throw new ConflictError('This settlement is not waiting for an MD.');
    assertDifferentPeople(x.preparedBy, actor.staffId, 'prepare and approve the same settlement');
    const open = (await tx.select().from(exitClearances).where(sql`${exitClearances.exitId} = ${x.id} AND ${exitClearances.doneAt} IS NULL`)).map((c) => c.desk);
    if (open.length) throw new ConflictError(`Still to clear: ${open.join(', ')}.`);
    await tx.update(employeeExits).set({ status: 'APPROVED', approvedBy: actor.staffId }).where(eq(employeeExits.id, x.id));
    await completeActionItemsByDedupeKey(tx, `hr.settlementStep:${x.id}:approve`);
    await createActionItem(tx, { kind: 'hr.settlementStep', assigneeRole: 'ACCOUNTS', entityType: 'employee_exit', entityId: x.id, href: `/hr/exits/${x.id}`, params: { step: 'pay' }, dedupeKey: `hr.settlementStep:${x.id}:pay` });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'exit.settlement_approved', entityType: 'employee', entityId: x.employeeId, ip: actor.ip });
  });
}

/** exits.pay — Accounts prepares; a second Accounts person checks with the bank's reference; FINAL_SETTLEMENT is posted. */
export async function paySettlement(db: DbOrTx, actor: Actor, input: { exitId: string; step: 'prepare'; fromAccountId: string } | { exitId: string; step: 'check'; reference: string }) {
  assertCan(actor, 'exits.pay');
  return db.transaction(async (tx) => {
    const [x] = await tx.select().from(employeeExits).where(eq(employeeExits.id, input.exitId)).for('update');
    if (!x || x.status !== 'APPROVED') throw new ConflictError('Only an approved settlement can be paid.');
    if (input.step === 'prepare') {
      if (x.payPreparedBy) throw new ConflictError('This payment is already prepared; a second person checks it.');
      await bankAccountCode(tx, input.fromAccountId);
      await tx.update(employeeExits).set({ payPreparedBy: actor.staffId, paymentAccountId: input.fromAccountId }).where(eq(employeeExits.id, x.id));
      await recordAudit(tx, { actorStaffId: actor.staffId, action: 'exit.payment_prepared', entityType: 'employee', entityId: x.employeeId, ip: actor.ip });
      return;
    }
    if (!x.payPreparedBy || !x.paymentAccountId) throw new ConflictError('Prepare the payment first.');
    assertDifferentPeople(x.payPreparedBy, actor.staffId, 'prepare and check the same settlement payment');
    const ref = parseInput(z.string().trim().min(4).max(60), input.reference);
    const [e] = await tx.select().from(employees).where(eq(employees.id, x.employeeId));
    for (const [code, name, type] of [['FINAL_SETTLEMENT_EXPENSE', 'Final settlements to leavers', 'EXPENSE'], ['STAFF_ADVANCE', 'Advances to staff', 'ASSET'],
      ['PAYROLL_DEDUCTIONS', 'Other salary deductions (TDS, recoveries) to clear', 'LIABILITY']] as const) await ensureAccount(tx, { code, name, type, kind: 'OTHER' });
    const items = x.settlementItems ?? [];
    const sum = (f: (i: (typeof items)[number]) => boolean) => items.filter(f).reduce((s, i) => s + BigInt(i.paise), 0n);
    const earn = sum((i) => i.kind === 'EARN'); const adv = sum((i) => i.label === ADVANCE_PAYROLL_LABEL); const other = sum((i) => i.kind === 'DEDUCT') - adv;
    const net = x.settlementNetPaise ?? 0n;
    const entries = [
      { accountCode: 'FINAL_SETTLEMENT_EXPENSE', side: 'DR' as const, amountPaise: earn }, { accountCode: 'STAFF_ADVANCE', side: 'CR' as const, amountPaise: adv },
      { accountCode: 'PAYROLL_DEDUCTIONS', side: 'CR' as const, amountPaise: other }, { accountCode: await bankAccountCode(tx, x.paymentAccountId), side: 'CR' as const, amountPaise: net },
    ].filter((l) => l.amountPaise > 0n);
    let transactionId: string | null = null;
    if (entries.length >= 2) {
      ({ transactionId } = await post(tx, actor, { kind: 'FINAL_SETTLEMENT', businessDate: todayIST(), branchId: e!.branchId, source: { type: 'employee_exit', id: x.id }, narration: `Final settlement ${e!.fullName} (${e!.code}) · ${ref}`, entries }));
    }
    await tx.update(employeeExits).set({ status: 'PAID', payCheckedBy: actor.staffId, paymentRef: ref, transactionId }).where(eq(employeeExits.id, x.id));
    await completeActionItemsByDedupeKey(tx, `hr.settlementStep:${x.id}:pay`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'exit.settlement_paid', entityType: 'employee', entityId: x.employeeId, after: { reference: ref, netPaise: net.toString() }, ip: actor.ip });
  });
}

/** exits.manage or exits.clear — every exit, newest first, with how many desks are still to clear. */
export async function listExits(db: DbOrTx, actor: Actor) {
  if (!can(actor, 'exits.manage') && !can(actor, 'exits.clear') && !can(actor, 'exits.pay')) throw new ForbiddenError('You cannot see exits.');
  return (await db.execute(sql`SELECT x.id, x.kind, x.last_day::text, x.status, x.created_at, e.code, e.full_name,
      (SELECT count(*) FROM exit_clearances c WHERE c.exit_id = x.id AND c.done_at IS NULL)::int AS open
    FROM employee_exits x JOIN employees e ON e.id = x.employee_id ORDER BY x.created_at DESC LIMIT 200`)).rows as { id: string; kind: string; last_day: string; status: string; code: string; full_name: string; open: number }[];
}

/** One exit with its desks and settlement. */
export async function exitDetail(db: DbOrTx, actor: Actor, exitId: string) {
  await listExits(db, actor);
  const [x] = await db.select().from(employeeExits).where(eq(employeeExits.id, exitId));
  if (!x) return null;
  const [e] = await db.select().from(employees).where(eq(employees.id, x.employeeId));
  const desks = (await db.execute(sql`SELECT c.desk, c.done_at, c.note, s.name AS done_by FROM exit_clearances c LEFT JOIN staff s ON s.id = c.done_by WHERE c.exit_id = ${x.id}
    ORDER BY array_position(ARRAY['HEAD','LOCKER','ACCOUNTS','IT','HR'], c.desk)`)).rows as { desk: ClearanceDesk; done_at: Date | null; note: string | null; done_by: string | null }[];
  return { exit: x, employee: e!, desks, advanceLeftPaise: await advanceBalance(db, x.employeeId) };
}
