// Test-only helpers for T4 tests: rows are inserted directly (T2's registerCustomer and T5's importer are stubs until merge).
import { randomBytes } from 'node:crypto';
import {
  branches, concerns, customerPhones, customers, eq, importBatches, loanEvents, loans, staff, type Db,
} from '@mmgc/db';
import { normaliseName, type LoanStatus, type LoanType, type Role } from '@mmgc/domain';
import { lookupHash, type Actor } from '@mmgc/platform';
import { makeStaff, type TestStaff } from '@mmgc/platform/testing';

let cidSeq = 5000;

export async function seedBranchRow(db: Db, code: string): Promise<{ id: string; name: string }> {
  const [created] = await db.insert(branches).values({ code, name: `${code} branch` }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(branches).where(eq(branches.code, code));
  return existing!;
}

export async function seedConcernRow(db: Db, code = 'GRC'): Promise<{ id: string; code: string }> {
  const [created] = await db.insert(concerns).values({ code, name: `${code} concern` }).onConflictDoNothing().returning();
  if (created) return created;
  const [existing] = await db.select().from(concerns).where(eq(concerns.code, code));
  return existing!;
}

export async function insertCustomer(
  db: Db,
  opts: { branchId: string; name?: string; cid?: string; legacySno?: string; aadhaarLast4?: string; phones?: string[]; riskFlags?: string[] },
): Promise<{ id: string; cid: string; fullName: string }> {
  const fullName = opts.name ?? `Customer ${cidSeq}`;
  const cid = opts.cid ?? `CID${cidSeq++}`;
  const [c] = await db.insert(customers).values({
    cid, branchId: opts.branchId, fullName, nameNormalised: normaliseName(fullName), legacySno: opts.legacySno ?? null,
    aadhaarLast4: opts.aadhaarLast4 ?? null, riskFlags: opts.riskFlags ?? [],
  }).returning();
  for (const [i, phone] of (opts.phones ?? []).entries()) {
    await db.insert(customerPhones).values({ customerId: c!.id, phone, phoneHash: lookupHash('PHONE', phone), isPrimary: i === 0, whatsapp: i === 0 });
  }
  return { id: c!.id, cid, fullName };
}

const testBatches = new WeakMap<Db, Promise<string>>();
/**
 * One committed import batch per test database for fixture loans. Stage 2's loans all come from the import (an
 * OPENING_BALANCE event); since Stage 3a a NATIVE loan needs a bookable scheme version and is booked by the payout check.
 */
export function testImportBatch(db: Db): Promise<string> {
  let p = testBatches.get(db);
  if (!p) {
    p = (async () => {
      const md = await makeStaff(db, { roles: ['MD'] });
      const [b] = await db.insert(importBatches).values({
        fileName: 'fixture.xlsx', fileSha256: randomBytes(32).toString('hex'), s3Key: 'imports/fixture.xlsx', mime: 'application/octet-stream',
        sizeBytes: 1, status: 'COMMITTED', uploadedBy: md.id, acceptedBy: md.id, acceptedAt: new Date(), committedBy: md.id, committedAt: new Date(),
      }).returning({ id: importBatches.id });
      return b!.id;
    })();
    testBatches.set(db, p);
  }
  return p;
}

/** An imported loan (source IMPORT), with an OPENING_BALANCE event when a pending amount is given. */
export async function insertLoan(
  db: Db,
  opts: {
    customerId: string; concernId: string; type: LoanType; subHead: string; principal: bigint;
    pendingPrincipal?: bigint; pendingInterest?: bigint; status?: LoanStatus; legacySno?: string;
    followByStaffId?: string | null; supportStaffId?: string | null; asOf?: string; roiBps?: number | null; loanDate?: string | null;
    vehicleNo?: string | null;
  },
): Promise<{ id: string }> {
  const [l] = await db.insert(loans).values({
    customerId: opts.customerId, concernId: opts.concernId, type: opts.type, subHead: opts.subHead, principalPaise: opts.principal,
    status: opts.status ?? 'OPEN', legacySno: opts.legacySno ?? null, source: 'IMPORT', importBatchId: await testImportBatch(db),
    followByStaffId: opts.followByStaffId ?? null, supportStaffId: opts.supportStaffId ?? null,
    roiBpsPerMonth: opts.roiBps ?? null, loanDate: opts.loanDate ?? null, vehicleNo: opts.vehicleNo ?? null,
  }).returning();
  if (opts.pendingPrincipal !== undefined || opts.pendingInterest !== undefined) {
    await db.insert(loanEvents).values({
      loanId: l!.id, seq: 1, kind: 'OPENING_BALANCE', eventDate: opts.asOf ?? '2026-11-01',
      principalPaise: opts.pendingPrincipal ?? 0n, interestPaise: opts.pendingInterest ?? 0n,
      payload: { monthsDue: 2, lastPaidDate: '2026-09-15', lastPaidPaise: '150000' },
    });
  }
  return { id: l!.id };
}

/** makeStaff, then moved to another branch (makeStaff always uses HO). */
export async function makeStaffIn(db: Db, roles: Role[], branchId: string, name?: string): Promise<TestStaff> {
  const s = await makeStaff(db, { roles, name });
  await db.update(staff).set({ branchId }).where(eq(staff.id, s.id));
  const actor: Actor = { ...s.actor, branchId };
  return { ...s, actor };
}
