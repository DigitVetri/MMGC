// Stage 8 · F — re-KYC by risk level and deceased borrowers (PDF §13.3 "periodic re-KYC reminders"; "A defined process
// for nominee or legal-heir verification, approval and release" — the record and its confirmation here; the claim and
// release process is later work).
//   risk     → Compliance sets LOW / MEDIUM / HIGH with a reason; the next due date = the last KYC + kyc.refresh months.
//   re-KYC   → Compliance records it (with what was collected); the next due date moves on.
//   job      → 30 days before a due date (and while overdue) an item for Compliance.
//   death    → any front-office person reports it; the OH (another person) confirms; reminders stop for that customer.
import { z } from 'zod';
import { customerDeaths, customerKycReviews, customers, eq, sql, type DbOrTx } from '@mmgc/db';
import { KYC_RISK_LEVELS, REKYC_REMIND_DAYS, addDays, addMonthsIso, todayIST, type KycRiskLevel } from '@mmgc/domain';
import {
  ConflictError, NotFoundError, ValidationError, assertCan, assertDifferentPeople, completeActionItemsByDedupeKey, createActionItem, getSetting, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';

const uuid = z.string().uuid();
const NOT_SET = 'An MD must set how often each risk level\'s KYC is refreshed, in Settings.';

async function latestReview(db: DbOrTx, customerId: string) {
  const [r] = (await db.execute(sql`SELECT risk_level, kyc_date::text, next_due_date::text FROM customer_kyc_reviews WHERE customer_id = ${customerId} ORDER BY created_at DESC LIMIT 1`)).rows as { risk_level: KycRiskLevel; kyc_date: string; next_due_date: string }[];
  return r ?? null;
}

/** kyc.risk — Compliance sets (or changes) a customer's KYC risk level with a reason. */
export async function setCustomerRisk(db: DbOrTx, actor: Actor, input: { customerId: string; level: KycRiskLevel; reason: string }) {
  assertCan(actor, 'kyc.risk');
  const v = parseInput(z.object({ customerId: uuid, level: z.enum(KYC_RISK_LEVELS), reason: z.string().trim().min(3).max(1000) }), input);
  const rules = await getSetting(db, 'kyc.refresh');
  if (!rules) throw new ValidationError(NOT_SET);
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: customers.id, createdAt: customers.createdAt }).from(customers).where(eq(customers.id, v.customerId)).for('update');
    if (!c) throw new NotFoundError('This customer was not found.');
    const last = await latestReview(tx, c.id);
    const kycDate = last?.kyc_date ?? c.createdAt.toISOString().slice(0, 10);
    const nextDueDate = addMonthsIso(kycDate, rules.monthsByRisk[v.level]);
    await tx.insert(customerKycReviews).values({ customerId: c.id, kind: 'RISK_SET', riskLevel: v.level, kycDate, nextDueDate, note: v.reason, byStaff: actor.staffId });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'kyc.risk_set', entityType: 'customer', entityId: c.id, after: { level: v.level, reason: v.reason, nextDueDate }, ip: actor.ip });
    return { nextDueDate };
  });
}

/** kyc.risk — Compliance records a completed re-KYC (self-declaration, fresh photo or address proof — what was collected). */
export async function recordRekyc(db: DbOrTx, actor: Actor, input: { customerId: string; note: string }) {
  assertCan(actor, 'kyc.risk');
  const v = parseInput(z.object({ customerId: uuid, note: z.string().trim().min(3).max(1000) }), input);
  const rules = await getSetting(db, 'kyc.refresh');
  if (!rules) throw new ValidationError(NOT_SET);
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, v.customerId)).for('update');
    if (!c) throw new NotFoundError('This customer was not found.');
    const last = await latestReview(tx, c.id);
    if (!last) throw new ValidationError('Set the customer\'s risk level first.');
    const today = todayIST();
    const nextDueDate = addMonthsIso(today, rules.monthsByRisk[last.risk_level]);
    await tx.insert(customerKycReviews).values({ customerId: c.id, kind: 'REKYC_DONE', riskLevel: last.risk_level, kycDate: today, nextDueDate, note: v.note, byStaff: actor.staffId });
    await completeActionItemsByDedupeKey(tx, `kyc.rekycDue:${c.id}:${last.next_due_date}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'kyc.rekyc_done', entityType: 'customer', entityId: c.id, after: { note: v.note, nextDueDate }, ip: actor.ip });
    return { nextDueDate };
  });
}

/** The daily job: an item for Compliance for each customer due within 30 days or overdue (not for a confirmed death). */
export async function runRekycDue(db: DbOrTx, today = todayIST()): Promise<{ items: number }> {
  const rows = (await db.execute(sql`SELECT DISTINCT ON (r.customer_id) r.customer_id, r.next_due_date::text AS due, c.cid, c.branch_id
    FROM customer_kyc_reviews r JOIN customers c ON c.id = r.customer_id
    WHERE NOT EXISTS (SELECT 1 FROM customer_deaths d WHERE d.customer_id = r.customer_id AND d.confirmed_by IS NOT NULL)
    ORDER BY r.customer_id, r.created_at DESC`)).rows as { customer_id: string; due: string; cid: string; branch_id: string }[];
  let items = 0;
  for (const r of rows.filter((x) => x.due <= addDays(today, REKYC_REMIND_DAYS))) {
    const made = await createActionItem(db, {
      kind: 'compliance.rekycDue', assigneeRole: 'COMPLIANCE', branchId: r.branch_id, entityType: 'customer', entityId: r.customer_id, href: '/compliance/rekyc',
      params: { cid: r.cid, date: r.due }, dedupeKey: `kyc.rekycDue:${r.customer_id}:${r.due}`,
    });
    if (made) items += 1;
  }
  return { items };
}

export interface RekycRow { customer_id: string; cid: string; name: string; risk_level: KycRiskLevel; kyc_date: string; next_due_date: string; note: string }

/** kyc.rekyc.view — customers with a risk level, soonest due first; and how many have none yet. */
export async function rekycList(db: DbOrTx, actor: Actor): Promise<{ rows: RekycRow[]; withoutRisk: number }> {
  assertCan(actor, 'kyc.rekyc.view');
  const rows = (await db.execute(sql`SELECT * FROM (SELECT DISTINCT ON (r.customer_id) r.customer_id, c.cid, c.full_name AS name, r.risk_level, r.kyc_date::text, r.next_due_date::text, r.note
    FROM customer_kyc_reviews r JOIN customers c ON c.id = r.customer_id ORDER BY r.customer_id, r.created_at DESC) x ORDER BY next_due_date LIMIT 300`)).rows as unknown as RekycRow[];
  const [n] = (await db.execute(sql`SELECT count(*)::int AS n FROM customers c WHERE NOT EXISTS (SELECT 1 FROM customer_kyc_reviews r WHERE r.customer_id = c.id)`)).rows as { n: number }[];
  return { rows, withoutRisk: n!.n };
}

/** deceased.report — any front-office person reports a borrower's death; the OH is asked to confirm. */
export async function reportCustomerDeath(db: DbOrTx, actor: Actor, input: { customerId: string; diedOn: string; note: string }) {
  assertCan(actor, 'deceased.report');
  const v = parseInput(z.object({ customerId: uuid, diedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().trim().min(3).max(1000) }), input);
  if (v.diedOn > todayIST()) throw new ValidationError('The date of death cannot be in the future.');
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: customers.id, cid: customers.cid, branchId: customers.branchId, name: customers.fullName }).from(customers).where(eq(customers.id, v.customerId));
    if (!c) throw new NotFoundError('This customer was not found.');
    const [row] = await tx.insert(customerDeaths).values({ customerId: c.id, diedOn: v.diedOn, note: v.note, reportedBy: actor.staffId }).onConflictDoNothing().returning();
    if (!row) throw new ConflictError('This customer\'s death is already recorded.');
    await createActionItem(tx, {
      kind: 'compliance.deathToConfirm', assigneeRole: 'OH', branchId: c.branchId, entityType: 'customer', entityId: c.id, href: '/compliance/rekyc',
      params: { cid: c.cid, name: c.name }, dedupeKey: `deceased.confirm:${row.id}`,
    });
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'customer.death_reported', entityType: 'customer', entityId: c.id, after: { diedOn: v.diedOn }, ip: actor.ip });
    return { deathId: row.id };
  });
}

/** deceased.confirm — the OH (not the reporter) confirms; from now on the customer gets no reminders. */
export async function confirmCustomerDeath(db: DbOrTx, actor: Actor, input: { deathId: string }) {
  assertCan(actor, 'deceased.confirm');
  const v = parseInput(z.object({ deathId: uuid }), input);
  return db.transaction(async (tx) => {
    const [d] = await tx.select().from(customerDeaths).where(eq(customerDeaths.id, v.deathId)).for('update');
    if (!d) throw new NotFoundError('This record was not found.');
    if (d.confirmedBy) throw new ConflictError('Already confirmed.');
    assertDifferentPeople(d.reportedBy, actor.staffId, 'reporting and confirming a death');
    await tx.update(customerDeaths).set({ confirmedBy: actor.staffId, confirmedAt: new Date() }).where(eq(customerDeaths.id, d.id));
    await completeActionItemsByDedupeKey(tx, `deceased.confirm:${d.id}`);
    await recordAudit(tx, { actorStaffId: actor.staffId, action: 'customer.death_confirmed', entityType: 'customer', entityId: d.customerId, after: {}, ip: actor.ip });
  });
}

/** Whether reminders must stop for a customer (a confirmed death). */
export async function isCustomerDeceased(db: DbOrTx, customerId: string): Promise<boolean> {
  const [r] = (await db.execute(sql`SELECT 1 FROM customer_deaths WHERE customer_id = ${customerId} AND confirmed_by IS NOT NULL`)).rows;
  return !!r;
}

export async function listCustomerDeaths(db: DbOrTx, actor: Actor) {
  assertCan(actor, 'kyc.rekyc.view');
  return (await db.execute(sql`SELECT d.id, d.customer_id, c.cid, c.full_name AS name, d.died_on::text, d.note, d.reported_by, r.name AS reporter, o.name AS confirmer
    FROM customer_deaths d JOIN customers c ON c.id = d.customer_id JOIN staff r ON r.id = d.reported_by LEFT JOIN staff o ON o.id = d.confirmed_by ORDER BY d.created_at DESC LIMIT 200`)).rows as {
    id: string; customer_id: string; cid: string; name: string; died_on: string; note: string; reported_by: string; reporter: string; confirmer: string | null;
  }[];
}
