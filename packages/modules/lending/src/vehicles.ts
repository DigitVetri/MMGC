// Owner: 3b track E. Vehicle record of a bike / car loan (spec §1 decision): full details, hypothecation flag, RC +
// insurance documents (insurance expiry through Stage 2 document expiry — AM-12: the VEHICLE_INSURANCE document's
// expiry drives the reminder; vehicles.insurance_expiry is the record's copy, written from the same input), status
// WITH_CUSTOMER / REPOSSESSED / PARKED + location, audited. Chassis / engine numbers are not personal data but never go
// into URLs, logs or audit values in full (last 4 only). A refusal never repeats the registration number (it can reach logs).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  and, customerEvents, customers, documents, eq, isNull, isRaisedException, loans, requests, sql, vehicleEvents, vehicles, type DbOrTx, type Tx,
} from '@mmgc/db';
import { VEHICLE_STATUSES, vehicleDetailsSchema, type VehicleDetails } from '@mmgc/domain';
import {
  NotFoundError, StaleEditError, ValidationError, assertCan, branchScope, parseInput, recordAudit, type Actor,
} from '@mmgc/platform';
import type { VehicleView } from './types-3b';

const REG_TAKEN = 'This registration number is already on an open loan or request. Check the number.';

/** Last 4 characters only (audit values, customer events). */
const last4 = (v: string) => `…${v.slice(-4)}`;
const masked = (d: VehicleDetails) => ({
  regNo: d.regNo, make: d.make, model: d.model, year: d.year, chassisNo: last4(d.chassisNo), engineNo: last4(d.engineNo),
  hypothecationNoted: d.hypothecationNoted, insuranceExpiry: d.insuranceExpiry, location: d.location,
});

/** The vehicle input of a request or an edit: the details + the insurance document they come with (AM-12). */
export const vehicleInputSchema = z.object({
  details: vehicleDetailsSchema,
  /** The customer's VEHICLE_INSURANCE document; its expiry date is the reminder's (Stage 2) and the record's. */
  insuranceDocumentId: z.uuid('Choose the insurance document').nullable(),
}).strict();
export type VehicleInput = z.output<typeof vehicleInputSchema>;

/**
 * AM-12: the insurance expiry has one source. With an insurance document, its expiry date is the vehicle's (it must be
 * set, and a typed date must agree); without one, no expiry is recorded (there would be no reminder).
 */
export async function insuranceExpiryOf(db: DbOrTx, customerId: string, v: VehicleInput): Promise<string | null> {
  if (!v.insuranceDocumentId) {
    if (v.details.insuranceExpiry) {
      throw new ValidationError('Upload the insurance document with its expiry date, then choose it here.', { insuranceDocumentId: 'Choose the insurance document' });
    }
    return null;
  }
  const [doc] = await db.select({ type: documents.type, customerId: documents.customerId, expiryDate: documents.expiryDate, supersededAt: documents.supersededAt })
    .from(documents).where(eq(documents.id, v.insuranceDocumentId));
  if (!doc || doc.customerId !== customerId || doc.type !== 'VEHICLE_INSURANCE' || doc.supersededAt) {
    throw new ValidationError('Choose a current insurance document of this customer.', { insuranceDocumentId: 'Choose the insurance document' });
  }
  if (!doc.expiryDate) {
    throw new ValidationError('The insurance document has no expiry date. Upload it again with its expiry date.', { insuranceDocumentId: 'The document needs its expiry date' });
  }
  if (v.details.insuranceExpiry && v.details.insuranceExpiry !== doc.expiryDate) {
    throw new ValidationError('The insurance expiry must be the date on the insurance document.', { 'details.insuranceExpiry': 'Use the document’s expiry date' });
  }
  return doc.expiryDate;
}

/**
 * Lock order (AM-6): the per-number advisory lock the DB trigger takes (vehicles_guard) is taken here first, before the
 * request's audit row, so the insert after raiseRequest never waits for a lock while holding the audit-chain lock.
 * Refuses a number already on an open loan or a live request (the trigger repeats it).
 */
export async function reserveRegNo(tx: Tx, regNo: string, exceptVehicleId: string | null): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`vehicle.reg:${regNo}`}, 0))`);
  const taken = await tx.execute(sql`
    SELECT 1 FROM vehicles v LEFT JOIN loans l ON l.id = v.loan_id LEFT JOIN requests r ON r.id = v.request_id
     WHERE v.reg_no = ${regNo} AND (${exceptVehicleId}::uuid IS NULL OR v.id <> ${exceptVehicleId}::uuid)
       AND l.status IS DISTINCT FROM 'CLOSED' AND NOT (v.loan_id IS NULL AND r.status IN ('REJECTED', 'CANCELLED')) LIMIT 1`);
  if (taken.rows.length > 0) throw new ValidationError(REG_TAKEN, { 'details.regNo': 'Already on an open loan or request' });
}

/**
 * Records the vehicle of a just-raised EMI_LOAN request (submitEmiLoan's transaction; reserveRegNo was called first):
 * the vehicles row (id chosen before the request so its data names it), its RECORDED event and the customer event.
 * The caller writes the audit row.
 */
export async function recordVehicleInTx(
  tx: Tx, actor: Actor, input: { vehicleId: string; requestId: string; customerId: string; branchId: string; details: VehicleDetails; insuranceExpiry: string | null },
): Promise<void> {
  const d = { ...input.details, insuranceExpiry: input.insuranceExpiry };
  try {
    await tx.insert(vehicles).values({
      id: input.vehicleId, requestId: input.requestId, customerId: input.customerId, branchId: input.branchId, regNo: d.regNo, make: d.make, model: d.model,
      year: d.year, chassisNo: d.chassisNo, engineNo: d.engineNo, hypothecationNoted: d.hypothecationNoted, insuranceExpiry: d.insuranceExpiry,
      location: d.location, createdBy: actor.staffId,
    });
  } catch (e) {
    if (isRaisedException(e)) throw new ValidationError(REG_TAKEN, { 'details.regNo': 'Already on an open loan or request' });
    throw e;
  }
  await tx.insert(vehicleEvents).values({ vehicleId: input.vehicleId, kind: 'RECORDED', details: masked(d), createdBy: actor.staffId });
  await tx.insert(customerEvents).values({
    customerId: input.customerId, kind: 'VEHICLE_RECORDED', actorStaffId: actor.staffId, entityType: 'vehicle', entityId: input.vehicleId,
    summary: { regNo: d.regNo, make: d.make, model: d.model },
  });
}

const editInput = z.object({
  vehicleId: z.uuid('Choose a vehicle'),
  expectedVersion: z.number().int().min(1),
}).extend(vehicleInputSchema.shape).strict();

/** The vehicle row in the actor's branch scope, locked (lock order: after the loan, before counters and the audit row). */
async function lockVehicle(tx: Tx, actor: Actor, vehicleId: string) {
  const scope = branchScope(actor, 'vehicle.manage');
  const [v] = await tx.select().from(vehicles).where(and(eq(vehicles.id, vehicleId), scope ? eq(vehicles.branchId, scope) : undefined)).for('update');
  if (!v) throw new NotFoundError('This vehicle was not found.');
  assertCan(actor, 'vehicle.manage', { branchId: v.branchId });
  return v;
}

/** A vehicle can change while its loan is open, or while its request is still live. */
async function assertLive(tx: Tx, v: typeof vehicles.$inferSelect): Promise<void> {
  if (v.loanId) {
    const [l] = await tx.select({ status: loans.status }).from(loans).where(eq(loans.id, v.loanId));
    if (l?.status === 'CLOSED') throw new ValidationError('This loan is closed; its vehicle record can no longer change.');
    return;
  }
  const [r] = await tx.select({ status: requests.status }).from(requests).where(eq(requests.id, v.requestId!));
  if (!r || r.status === 'REJECTED' || r.status === 'CANCELLED') throw new ValidationError('This request is closed; its vehicle record can no longer change.');
}

/**
 * vehicle.manage: edits the details of a recorded vehicle (a new vehicle is recorded with its EMI_LOAN request —
 * submitEmiLoan). One DETAILS_CHANGED event naming the fields that changed (+ HYPOTHECATION_NOTED when the RC now notes
 * it), audited. A stale version is refused.
 */
export async function saveVehicle(db: DbOrTx, actor: Actor, input: unknown): Promise<{ vehicleId: string }> {
  assertCan(actor, 'vehicle.manage');
  const p = parseInput(editInput, input);
  return db.transaction(async (tx) => {
    const v = await lockVehicle(tx, actor, p.vehicleId);
    if (v.version !== p.expectedVersion) throw new StaleEditError();
    await assertLive(tx, v);
    const insuranceExpiry = await insuranceExpiryOf(tx, v.customerId, p);
    const after: VehicleDetails = { ...p.details, insuranceExpiry };
    const before: VehicleDetails = {
      regNo: v.regNo, make: v.make, model: v.model, year: v.year, chassisNo: v.chassisNo, engineNo: v.engineNo, hypothecationNoted: v.hypothecationNoted,
      insuranceExpiry: v.insuranceExpiry, location: v.location,
    };
    const changed = (Object.keys(after) as (keyof VehicleDetails)[]).filter((k) => after[k] !== before[k]);
    if (changed.length === 0) return { vehicleId: v.id };
    if (after.regNo !== before.regNo) await reserveRegNo(tx, after.regNo, v.id);
    if (!before.hypothecationNoted && after.hypothecationNoted) {
      await tx.insert(vehicleEvents).values({ vehicleId: v.id, kind: 'HYPOTHECATION_NOTED', details: {}, createdBy: actor.staffId });
    }
    await tx.insert(vehicleEvents).values({ vehicleId: v.id, kind: 'DETAILS_CHANGED', details: { fields: changed }, createdBy: actor.staffId });
    try {
      await tx.update(vehicles).set({
        regNo: after.regNo, make: after.make, model: after.model, year: after.year, chassisNo: after.chassisNo, engineNo: after.engineNo,
        hypothecationNoted: after.hypothecationNoted, insuranceExpiry: after.insuranceExpiry, location: after.location, version: v.version + 1,
      }).where(eq(vehicles.id, v.id));
    } catch (e) {
      if (isRaisedException(e)) throw new ValidationError(REG_TAKEN, { 'details.regNo': 'Already on an open loan or request' });
      throw e;
    }
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'vehicle.updated', entityType: 'vehicle', entityId: v.id, before: masked(before), after: masked(after), ip: actor.ip,
    });
    return { vehicleId: v.id };
  });
}

const statusInput = z.object({
  vehicleId: z.uuid('Choose a vehicle'),
  expectedVersion: z.number().int().min(1),
  status: z.enum(VEHICLE_STATUSES, 'Choose where the vehicle is'),
  location: z.string().trim().max(200, 'Keep the location under 200 characters').nullable(),
  note: z.string().trim().min(3, 'Say why the status changes').max(500, 'Keep the note under 500 characters'),
}).strict().superRefine((v, ctx) => {
  if (v.status !== 'WITH_CUSTOMER' && !v.location) ctx.addIssue({ code: 'custom', path: ['location'], message: 'Say where the vehicle is kept' });
});

/** vehicle.manage: status change `{ vehicleId, status, location, note }` (note required; audited; customer event). */
export async function setVehicleStatus(db: DbOrTx, actor: Actor, input: unknown): Promise<void> {
  assertCan(actor, 'vehicle.manage');
  const p = parseInput(statusInput, input);
  await db.transaction(async (tx) => {
    const v = await lockVehicle(tx, actor, p.vehicleId);
    if (v.version !== p.expectedVersion) throw new StaleEditError();
    if (!v.loanId) throw new ValidationError('The vehicle’s status is recorded once its loan is paid out.');
    await assertLive(tx, v);
    if (v.status === p.status && (v.location ?? null) === (p.location ?? null)) throw new ValidationError('Nothing changed: choose a different status or location.');
    await tx.insert(vehicleEvents).values({
      vehicleId: v.id, kind: 'STATUS_CHANGED', statusBefore: v.status, statusAfter: p.status, details: { location: p.location }, note: p.note, createdBy: actor.staffId,
    });
    await tx.update(vehicles).set({ status: p.status, location: p.location, version: v.version + 1 }).where(eq(vehicles.id, v.id));
    await tx.insert(customerEvents).values({
      customerId: v.customerId, kind: 'VEHICLE_STATUS_CHANGED', actorStaffId: actor.staffId, entityType: 'vehicle', entityId: v.id,
      summary: { regNo: v.regNo, from: v.status, to: p.status },
    });
    await recordAudit(tx, {
      actorStaffId: actor.staffId, action: 'vehicle.status_changed', entityType: 'vehicle', entityId: v.id,
      before: { status: v.status, location: v.location }, after: { status: p.status, location: p.location }, reason: p.note, ip: actor.ip,
    });
  });
}

/** loans.view: the vehicle of a loan (or of an EMI_LOAN request), in the actor's branch scope. */
export async function getVehicle(db: DbOrTx, actor: Actor, ref: { loanId?: string; requestId?: string }): Promise<VehicleView | null> {
  assertCan(actor, 'loans.view');
  if (!ref.loanId && !ref.requestId) return null;
  const scope = branchScope(actor, 'loans.view');
  const [v] = await db.select().from(vehicles)
    .where(and(ref.loanId ? eq(vehicles.loanId, ref.loanId) : eq(vehicles.requestId, ref.requestId!), scope ? eq(vehicles.branchId, scope) : undefined));
  if (!v) return null;
  return {
    id: v.id, loanId: v.loanId, regNo: v.regNo, make: v.make, model: v.model, year: v.year, hypothecationNoted: v.hypothecationNoted,
    insuranceExpiry: v.insuranceExpiry, status: v.status, location: v.location,
  };
}

/** The vehicle's version and full details for the edit form (vehicle.manage; chassis / engine numbers shown in full there). */
export async function getVehicleForEdit(db: DbOrTx, actor: Actor, vehicleId: string): Promise<(VehicleView & { version: number; chassisNo: string; engineNo: string }) | null> {
  assertCan(actor, 'vehicle.manage');
  const scope = branchScope(actor, 'vehicle.manage');
  const [v] = await db.select().from(vehicles).where(and(eq(vehicles.id, vehicleId), scope ? eq(vehicles.branchId, scope) : undefined));
  if (!v) return null;
  return {
    id: v.id, loanId: v.loanId, regNo: v.regNo, make: v.make, model: v.model, year: v.year, hypothecationNoted: v.hypothecationNoted,
    insuranceExpiry: v.insuranceExpiry, status: v.status, location: v.location, version: v.version, chassisNo: v.chassisNo, engineNo: v.engineNo,
  };
}

/** The customer's current insurance documents (for the vehicle form's picker). */
export async function insuranceDocumentsOf(db: DbOrTx, actor: Actor, customerId: string): Promise<{ id: string; expiryDate: string | null; uploadedAt: Date }[]> {
  assertCan(actor, 'vehicle.manage');
  const scope = branchScope(actor, 'vehicle.manage');
  return db.select({ id: documents.id, expiryDate: documents.expiryDate, uploadedAt: documents.uploadedAt }).from(documents)
    .innerJoin(customers, eq(customers.id, documents.customerId))
    .where(and(eq(documents.customerId, customerId), eq(documents.type, 'VEHICLE_INSURANCE'), isNull(documents.supersededAt), scope ? eq(customers.branchId, scope) : undefined));
}

export const newVehicleId = (): string => randomUUID();
